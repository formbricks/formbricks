import {
  GOOGLE_REQUEST_TIMEOUT_MS,
  authorizedIntegration,
  cacheMock,
  createFakeSheet,
  emptyHeaderRow,
  getSpreadsheetNameById,
  googleClientOptions,
  lockExpiresAt,
  lockStore,
  refreshAccessTokenMock,
  renewalsFail,
  respondAsync,
  sheetsMock,
  spreadsheetsGetMock,
  writeData,
} from "./__mocks__/service-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  AuthenticationError,
  OperationNotAllowedError,
  ResourceNotFoundError,
  UnknownError,
  ValidationError,
} from "@formbricks/types/errors";
import { TIntegrationGoogleSheets } from "@formbricks/types/integration/google-sheet";
import {
  GOOGLE_SHEET_INTEGRATION_INSUFFICIENT_PERMISSION,
  GOOGLE_SHEET_INTEGRATION_INSUFFICIENT_SCOPES,
  GOOGLE_SHEET_INTEGRATION_INVALID_GRANT,
} from "@/lib/googleSheet/constants";
import { createOrUpdateIntegration } from "@/lib/integration/service";

/**
 * The shape the integration has once ENG-2078's redaction has blanked `config.key`: schema-valid,
 * because `ZGoogleCredential` types both tokens as `z.string()`, but unusable for auth.
 */
const redactedIntegration = {
  id: "integration1",
  type: "googleSheets",
  workspaceId: "ws1",
  config: {
    email: "owner@example.com",
    data: [],
    key: {
      scope: "https://www.googleapis.com/auth/spreadsheets",
      token_type: "Bearer",
      expiry_date: 0,
      access_token: "",
      refresh_token: "",
    },
  },
} as TIntegrationGoogleSheets;

// ENG-2303: a blank refresh token reached googleapis, which surfaced it as a bare "No refresh token is
// set." straight into a user-facing toast. It has to fail as the reconnect case instead, which the modal
// maps to a real message. Nothing here touches the network: the guard short-circuits before any Google
// call, which is also what keeps this test hermetic.
describe("getSpreadsheetNameById", () => {
  test("throws an invalid_grant AuthenticationError when the stored refresh token is blank", async () => {
    await expect(getSpreadsheetNameById(redactedIntegration, "sheet1")).rejects.toThrow(
      new AuthenticationError(GOOGLE_SHEET_INTEGRATION_INVALID_GRANT)
    );
  });

  // ENG-2807: Google's scope rejection never says "permission", so it slipped past the permission guard
  // and reached the user as a raw English Google string. It needs its own code, because the fix is to
  // reconnect and grant the Sheets scope, not to share the spreadsheet.
  describe("when Google rejects the spreadsheet fetch", () => {
    const rejectWith = (message: string) => {
      spreadsheetsGetMock.mockImplementation((_params, callback: (err: Error | null) => void) => {
        setTimeout(() => callback(new Error(message)), 0);
      });
    };

    beforeEach(() => {
      spreadsheetsGetMock.mockReset();
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    test("maps a missing OAuth scope to the insufficient_scopes code", async () => {
      rejectWith("Request had insufficient authentication scopes.");

      await expect(getSpreadsheetNameById(authorizedIntegration, "sheet1")).rejects.toThrow(
        new OperationNotAllowedError(GOOGLE_SHEET_INTEGRATION_INSUFFICIENT_SCOPES)
      );
    });

    test("keeps mapping a sharing problem to the insufficient_permission code", async () => {
      rejectWith("The caller does not have permission");

      await expect(getSpreadsheetNameById(authorizedIntegration, "sheet1")).rejects.toThrow(
        new OperationNotAllowedError(GOOGLE_SHEET_INTEGRATION_INSUFFICIENT_PERMISSION)
      );
    });

    // A mistyped or deleted spreadsheet is the caller's to fix, not a Google failure.
    test("rejects with a ResourceNotFoundError when Google answers 404", async () => {
      spreadsheetsGetMock.mockImplementation((_params, callback: (err: Error | null) => void) => {
        setTimeout(
          () => callback(Object.assign(new Error("Requested entity was not found."), { status: 404 })),
          0
        );
      });

      await expect(getSpreadsheetNameById(authorizedIntegration, "missing-sheet")).rejects.toThrow(
        new ResourceNotFoundError("Spreadsheet", "missing-sheet")
      );
    });

    test("wraps any other Google error in an UnknownError", async () => {
      rejectWith("Requested entity was not found.");

      await expect(getSpreadsheetNameById(authorizedIntegration, "sheet1")).rejects.toThrow(UnknownError);
    });
  });
});

// ENG-2250: both writes used to `throw` from inside the node-style googleapis callback, so the error
// escaped `writeData`'s own `try/catch` and surfaced as an unhandled rejection while `writeData` itself
// resolved — the pipeline recorded a success and the customer's sheet quietly stopped filling up.
describe("writeData", () => {
  beforeEach(() => {
    lockStore.clear();
    lockExpiresAt.clear();
    renewalsFail.current = false;
    cacheMock.tryLock.mockClear();
    cacheMock.runRedisOperation.mockClear();
    sheetsMock.get.mockReset();
    sheetsMock.update.mockReset();
    sheetsMock.append.mockReset();
    sheetsMock.get.mockImplementation(emptyHeaderRow);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("rejects legacy labels that do not line up with the labels, before touching the sheet", async () => {
    await expect(writeData(authorizedIntegration, "sheet1", ["answer"], ["question"], [])).rejects.toThrow(
      ValidationError
    );
    expect(sheetsMock.update).not.toHaveBeenCalled();
    expect(sheetsMock.append).not.toHaveBeenCalled();
  });

  test("rejects with an UnknownError when the append callback reports an error", async () => {
    sheetsMock.update.mockImplementation(respondAsync(null));
    sheetsMock.append.mockImplementation(respondAsync(new Error("The caller does not have permission")));

    await expect(writeData(authorizedIntegration, "sheet1", ["answer"], ["question"])).rejects.toThrow(
      new UnknownError("Error while appending data: The caller does not have permission")
    );
  });

  test("rejects with an UnknownError when the header update callback reports an error", async () => {
    sheetsMock.update.mockImplementation(respondAsync(new Error("Requested entity was not found")));

    await expect(writeData(authorizedIntegration, "sheet1", ["answer"], ["question"])).rejects.toThrow(
      new UnknownError("Error while appending data: Requested entity was not found")
    );
    expect(sheetsMock.append).not.toHaveBeenCalled();
  });

  // ENG-3765: googleapis sets no timeout, so a hung Google would hold the response pipeline worker.
  test("bounds the token check, a token refresh and every Sheets call", async () => {
    sheetsMock.update.mockImplementation(respondAsync(null));
    sheetsMock.append.mockImplementation(respondAsync(null));

    await writeData(authorizedIntegration, "sheet1", ["answer"], ["question"]);

    expect(vi.mocked(fetch).mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    expect(googleClientOptions.oAuth2).toHaveBeenCalledWith(
      expect.objectContaining({ transporterOptions: { timeout: GOOGLE_REQUEST_TIMEOUT_MS } })
    );
    expect(googleClientOptions.sheets).toHaveBeenCalledWith(
      expect.objectContaining({ timeout: GOOGLE_REQUEST_TIMEOUT_MS })
    );
  });

  // ENG-3765: a refresh saves the integration as this job loaded it, so a timed-out check must not start
  // one: it could put back a mapping or a connection the owner changed meanwhile.
  test("fails the write when the token check times out, without refreshing or saving the integration", async () => {
    refreshAccessTokenMock.mockClear();
    vi.mocked(createOrUpdateIntegration).mockClear();
    vi.mocked(fetch).mockRejectedValue(new DOMException("The operation timed out.", "TimeoutError"));

    await expect(writeData(authorizedIntegration, "sheet1", ["answer"], ["question"])).rejects.toThrow(
      "The operation timed out."
    );

    expect(refreshAccessTokenMock).not.toHaveBeenCalled();
    expect(createOrUpdateIntegration).not.toHaveBeenCalled();
    expect(sheetsMock.append).not.toHaveBeenCalled();
  });

  test("resolves only after both writes have completed", async () => {
    const completed: string[] = [];
    sheetsMock.update.mockImplementation(respondAsync(null, () => completed.push("update")));
    sheetsMock.append.mockImplementation(respondAsync(null, () => completed.push("append")));

    await writeData(authorizedIntegration, "sheet1", ["answer"], ["question"]);

    expect(completed).toEqual(["update", "append"]);
  });

  test("rejects with an UnknownError when reading the header row fails, without writing", async () => {
    sheetsMock.get.mockImplementation((_params: unknown, callback: (err: Error | null) => void) => {
      setTimeout(() => callback(new Error("Requested entity was not found")), 0);
    });

    await expect(writeData(authorizedIntegration, "sheet1", ["answer"], ["question"])).rejects.toThrow(
      new UnknownError("Error while reading the header row: Requested entity was not found")
    );
    expect(sheetsMock.update).not.toHaveBeenCalled();
    expect(sheetsMock.append).not.toHaveBeenCalled();
  });

  // ENG-3907: each response used to rewrite row 1 with its own labels and append its values by position,
  // so a later contact with a different attribute set relabelled every earlier row.
  describe("keeps every row aligned with its column headers", () => {
    /** An in-memory spreadsheet behind the get/update/append mocks. */
    const useFakeSheet = () => {
      const sheet: string[][] = [];
      sheetsMock.get.mockImplementation(
        (
          _params: unknown,
          callback: (err: Error | null, res?: { data: { values?: string[][] } }) => void
        ) => {
          setTimeout(() => callback(null, { data: sheet[0] ? { values: [[...sheet[0]]] } : {} }), 0);
        }
      );
      sheetsMock.update.mockImplementation(
        (params: { requestBody: { values: string[][] } }, callback: (err: Error | null) => void) => {
          setTimeout(() => {
            sheet[0] = [...params.requestBody.values[0]];
            callback(null);
          }, 0);
        }
      );
      sheetsMock.append.mockImplementation(
        (params: { requestBody: { values: string[][] } }, callback: (err: Error | null) => void) => {
          setTimeout(() => {
            if (sheet.length === 0) sheet.push([]);
            sheet.push([...params.requestBody.values[0]]);
            callback(null);
          }, 0);
        }
      );
      return sheet;
    };

    /** Reads the sheet back as one label → value record per response row. */
    const asRecords = (sheet: string[][]) =>
      sheet
        .slice(1)
        .map((row) =>
          Object.fromEntries(
            sheet[0]
              .map((label, index): [string, string] => [label, row[index] ?? ""])
              .filter(([, value]) => value !== "")
          )
        );

    test("two contacts with different attribute sets and order keep their own values", async () => {
      const sheet = useFakeSheet();

      await writeData(
        authorizedIntegration,
        "sheet1",
        ["Great", "pro", "a@example.com"],
        ["How was it?", "person.plan", "person.email"]
      );
      await writeData(
        authorizedIntegration,
        "sheet1",
        ["Okay", "b@example.com", "Acme", "free"],
        ["How was it?", "person.email", "person.company", "person.plan"]
      );

      expect(sheet[0]).toEqual(["How was it?", "person.plan", "person.email", "person.company"]);
      expect(asRecords(sheet)).toEqual([
        { "How was it?": "Great", "person.plan": "pro", "person.email": "a@example.com" },
        {
          "How was it?": "Okay",
          "person.plan": "free",
          "person.email": "b@example.com",
          "person.company": "Acme",
        },
      ]);
    });

    test("a response missing a computed variable or attributes leaves those cells empty", async () => {
      const sheet = useFakeSheet();

      await writeData(
        authorizedIntegration,
        "sheet1",
        ["Great", "42", "2026-01-01", "a@example.com"],
        ["How was it?", "score", "Created At", "person.email"]
      );
      // An anonymous, API-created response: no captured `score`, no contact attributes.
      await writeData(authorizedIntegration, "sheet1", ["Bad", "2026-01-02"], ["How was it?", "Created At"]);

      expect(sheet[0]).toEqual(["How was it?", "score", "Created At", "person.email"]);
      expect(sheet[2]).toEqual(["Bad", "", "2026-01-02", ""]);
      expect(asRecords(sheet)[0]).toEqual({
        "How was it?": "Great",
        score: "42",
        "Created At": "2026-01-01",
        "person.email": "a@example.com",
      });
    });

    test("does not rewrite the header row when it already covers every label", async () => {
      sheetsMock.get.mockImplementation(
        (
          _params: unknown,
          callback: (err: Error | null, res?: { data: { values?: string[][] } }) => void
        ) => {
          setTimeout(() => callback(null, { data: { values: [["Q1", "Q2"]] } }), 0);
        }
      );
      sheetsMock.append.mockImplementation(respondAsync(null));

      await writeData(authorizedIntegration, "sheet1", ["b", "a"], ["Q2", "Q1"]);

      expect(sheetsMock.update).not.toHaveBeenCalled();
      expect(sheetsMock.append).toHaveBeenCalledWith(
        expect.objectContaining({ requestBody: { values: [["a", "b"]] } }),
        expect.any(Function)
      );
    });
    test("reads number and boolean header cells as their text, and other cells as empty", async () => {
      sheetsMock.get.mockImplementation(
        (
          _params: unknown,
          callback: (err: Error | null, res?: { data: { values?: unknown[][] } }) => void
        ) => {
          setTimeout(() => callback(null, { data: { values: [["Q1", 5, true, { note: "x" }]] } }), 0);
        }
      );
      sheetsMock.update.mockImplementation(respondAsync(null));
      sheetsMock.append.mockImplementation(respondAsync(null));

      // "Q2" is new, so the header row is rewritten from the cells as read: the object cell must come back
      // empty rather than as "[object Object]".
      await writeData(authorizedIntegration, "sheet1", ["c", "b", "a", "d"], ["true", "5", "Q1", "Q2"]);

      expect(sheetsMock.update).toHaveBeenCalledWith(
        expect.objectContaining({ requestBody: { values: [["Q1", "5", "true", "", "Q2"]] } }),
        expect.any(Function)
      );
      expect(sheetsMock.append).toHaveBeenCalledWith(
        expect.objectContaining({ requestBody: { values: [["a", "b", "c", "", "d"]] } }),
        expect.any(Function)
      );
    });
  });

  test("keeps every response as its own row when the first answer is empty", async () => {
    const rows = createFakeSheet();
    const header = ["Welcome (CTA)", "How did you hear about us?", "Rating"];

    await writeData(authorizedIntegration, "sheet1", ["", "Friend", "5"], header);
    await writeData(authorizedIntegration, "sheet1", ["", "Search", "3"], header);
    await writeData(authorizedIntegration, "sheet1", ["", "Ad", "4"], header);

    expect(rows).toEqual([header, ["", "Friend", "5"], ["", "Search", "3"], ["", "Ad", "4"]]);
  });
});
