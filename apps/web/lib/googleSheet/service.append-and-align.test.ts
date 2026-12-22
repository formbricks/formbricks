import {
  alignRowToHeaders,
  authorizedIntegration,
  cacheMock,
  createFakeSheet,
  emptyHeaderRow,
  lockExpiresAt,
  lockStore,
  renewalsFail,
  respondAsync,
  sheetsMock,
  writeData,
} from "./__mocks__/service-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { UnknownError } from "@formbricks/types/errors";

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

  test("keeps appending below earlier rows when only some responses start empty", async () => {
    const rows = createFakeSheet();
    const header = ["Question 1", "Question 2"];

    await writeData(authorizedIntegration, "sheet1", ["a", "b"], header);
    await writeData(authorizedIntegration, "sheet1", ["", "c"], header);
    await writeData(authorizedIntegration, "sheet1", ["d", "e"], header);

    expect(rows).toEqual([header, ["a", "b"], ["", "c"], ["d", "e"]]);
  });

  test("anchors the append on the header row the integration writes", async () => {
    createFakeSheet();
    const header = Array.from({ length: 28 }, (_, index) => `Column ${index + 1}`);

    await writeData(authorizedIntegration, "sheet1", Array(28).fill("x"), header);

    expect(sheetsMock.update.mock.calls[0][0]).toMatchObject({ range: "A1" });
    expect(sheetsMock.append.mock.calls[0][0]).toMatchObject({ range: "A1:AB1" });
  });

  test("anchors the append on the full header row when it is wider than the response", async () => {
    const rows = createFakeSheet();
    const header = Array.from({ length: 28 }, (_, index) => `Column ${index + 1}`);

    await writeData(authorizedIntegration, "sheet1", Array(28).fill("x"), header);
    await writeData(authorizedIntegration, "sheet1", ["", "y"], ["Column 1", "Column 2"]);

    expect(sheetsMock.update).toHaveBeenCalledTimes(1);
    expect(sheetsMock.append.mock.calls[1][0]).toMatchObject({ range: "A1:AB1" });
    expect(rows[2]).toEqual(["", "y", ...Array(26).fill("")]);
  });
  // ENG-3907: the header read, header write and append run as one sequence per spreadsheet, so two jobs
  // on different workers cannot both extend the header from the same read.
  describe("serializes writes to one spreadsheet", () => {
    const lockKey = "fb:integration:google-sheets:sheet1:write-lock";

    test("holds the spreadsheet's lock across the read and both writes, then releases it", async () => {
      const lockHeldDuring: string[] = [];
      const record = (step: string) => () => {
        if (lockStore.has(lockKey)) lockHeldDuring.push(step);
      };
      sheetsMock.get.mockImplementation(
        (_params: unknown, callback: (err: null, res: { data: object }) => void) => {
          record("get")();
          setTimeout(() => callback(null, { data: {} }), 0);
        }
      );
      sheetsMock.update.mockImplementation(respondAsync(null, record("update")));
      sheetsMock.append.mockImplementation(respondAsync(null, record("append")));

      await writeData(authorizedIntegration, "sheet1", ["answer"], ["question"]);

      expect(lockHeldDuring).toEqual(["get", "update", "append"]);
      expect(lockStore.has(lockKey)).toBe(false);
    });

    test("two concurrent writes with new labels both keep their columns", async () => {
      const sheet: string[][] = [["Q1"]];
      sheetsMock.get.mockImplementation(
        (_params: unknown, callback: (err: null, res: { data: { values: string[][] } }) => void) => {
          const header = [...sheet[0]];
          setTimeout(() => callback(null, { data: { values: [header] } }), 5);
        }
      );
      sheetsMock.update.mockImplementation(
        (params: { requestBody: { values: string[][] } }, callback: (err: null) => void) => {
          setTimeout(() => {
            sheet[0] = [...params.requestBody.values[0]];
            callback(null);
          }, 5);
        }
      );
      sheetsMock.append.mockImplementation(
        (params: { requestBody: { values: string[][] } }, callback: (err: null) => void) => {
          setTimeout(() => {
            sheet.push([...params.requestBody.values[0]]);
            callback(null);
          }, 5);
        }
      );

      await Promise.all([
        writeData(authorizedIntegration, "sheet1", ["a", "plan-a"], ["Q1", "person.plan"]),
        writeData(authorizedIntegration, "sheet1", ["b", "acme"], ["Q1", "person.company"]),
      ]);

      expect(sheet[0]).toEqual(["Q1", "person.plan", "person.company"]);
      expect(sheet.slice(1)).toEqual([
        ["a", "plan-a"],
        ["b", "", "acme"],
      ]);
    });

    test("releases the lock when Google refuses a write", async () => {
      sheetsMock.update.mockImplementation(
        respondAsync(Object.assign(new Error("Requested entity was not found"), { status: 404 }))
      );

      await expect(writeData(authorizedIntegration, "sheet1", ["answer"], ["question"])).rejects.toThrow(
        UnknownError
      );
      expect(lockStore.has(lockKey)).toBe(false);
    });

    // ENG-3765: Google may still apply a header update that timed out here. Released at once, the lock would
    // let the next writer add a column that this late update then overwrites.
    test("keeps the lock until its lease ends when a header update gets no answer", async () => {
      sheetsMock.update.mockImplementation(
        respondAsync(new DOMException("The operation was aborted due to timeout", "TimeoutError"))
      );

      await expect(writeData(authorizedIntegration, "sheet1", ["answer"], ["question"])).rejects.toThrow(
        UnknownError
      );
      expect(lockStore.has(lockKey)).toBe(true);
      expect(sheetsMock.append).not.toHaveBeenCalled();
    });

    describe("while a write outlasts the renewal interval", () => {
      beforeEach(() => {
        // The service's own setTimeout calls stay real; the clock and the renewal interval are faked.
        vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      /** Header read that runs `during` (the clock is free to move there), then answers with an empty sheet. */
      const slowHeaderRead =
        (during: () => Promise<void> | void) =>
        (_params: unknown, callback: (err: null, res: { data: object }) => void) => {
          void Promise.resolve(during()).then(() => callback(null, { data: {} }));
        };

      test("keeps the lock past the original 30 s lease while renewals succeed", async () => {
        let otherWriterGotLock: boolean | undefined;
        sheetsMock.get.mockImplementation(
          slowHeaderRead(async () => {
            await vi.advanceTimersByTimeAsync(45_000);
            const attempt = await cacheMock.tryLock(lockKey, "other-writer", 30_000);
            otherWriterGotLock = attempt.ok && attempt.data;
          })
        );
        sheetsMock.update.mockImplementation(respondAsync(null));
        sheetsMock.append.mockImplementation(respondAsync(null));

        await writeData(authorizedIntegration, "sheet1", ["answer"], ["question"]);

        expect(otherWriterGotLock).toBe(false);
        expect(sheetsMock.update).toHaveBeenCalledTimes(1);
        expect(sheetsMock.append).toHaveBeenCalledTimes(1);
        expect(lockStore.has(lockKey)).toBe(false);
      });

      test("writes nothing once renewals have failed for most of the lease", async () => {
        sheetsMock.get.mockImplementation(
          slowHeaderRead(async () => {
            renewalsFail.current = true;
            await vi.advanceTimersByTimeAsync(20_000);
          })
        );
        sheetsMock.update.mockImplementation(respondAsync(null));
        sheetsMock.append.mockImplementation(respondAsync(null));

        await expect(writeData(authorizedIntegration, "sheet1", ["answer"], ["question"])).rejects.toThrow(
          new UnknownError("Could not renew the Google Sheets write lock in time; nothing more was written")
        );
        expect(sheetsMock.update).not.toHaveBeenCalled();
        expect(sheetsMock.append).not.toHaveBeenCalled();
        // The lease had not lapsed yet, so the release still frees the sheet.
        expect(lockStore.has(lockKey)).toBe(false);
      });

      test("writes nothing once another writer has taken the lapsed lock", async () => {
        // The lease lapsed during the read and another writer took the lock.
        sheetsMock.get.mockImplementation(
          slowHeaderRead(async () => {
            lockStore.set(lockKey, "other-writer");
            lockExpiresAt.delete(lockKey);
            await vi.advanceTimersByTimeAsync(10_000);
          })
        );

        await expect(writeData(authorizedIntegration, "sheet1", ["answer"], ["question"])).rejects.toThrow(
          new UnknownError("Lost the Google Sheets write lock to another writer; nothing more was written")
        );
        expect(sheetsMock.update).not.toHaveBeenCalled();
        expect(sheetsMock.append).not.toHaveBeenCalled();
        expect(lockStore.get(lockKey)).toBe("other-writer");
      });
    });

    test("still writes when Redis is unavailable", async () => {
      cacheMock.tryLock.mockResolvedValueOnce({ ok: false, error: { code: "redis_connection_error" } });
      sheetsMock.update.mockImplementation(respondAsync(null));
      sheetsMock.append.mockImplementation(respondAsync(null));

      await writeData(authorizedIntegration, "sheet1", ["answer"], ["question"]);

      expect(sheetsMock.append).toHaveBeenCalledTimes(1);
      expect(cacheMock.runRedisOperation).not.toHaveBeenCalled();
    });
  });
});

describe("alignRowToHeaders", () => {
  test("matches a repeated label by occurrence", () => {
    expect(alignRowToHeaders(["Name", "Name"], ["Name", "Name"], ["first", "second"])).toEqual({
      headers: ["Name", "Name"],
      row: ["first", "second"],
      headersChanged: false,
    });
  });

  test("appends a further occurrence of a known label as a new column", () => {
    expect(alignRowToHeaders(["Name"], ["Name", "Name"], ["first", "second"])).toEqual({
      headers: ["Name", "Name"],
      row: ["first", "second"],
      headersChanged: true,
    });
  });

  test("writes the response's own labels as the header on an empty sheet", () => {
    expect(alignRowToHeaders([], ["Q1", "Q2"], ["a", "b"])).toEqual({
      headers: ["Q1", "Q2"],
      row: ["a", "b"],
      headersChanged: true,
    });
  });

  // ENG-3682: a two-paragraph headline was labelled "First lineSecond line" before the fix and
  // "First line Second line" after it. The sheet matches headers by name.
  describe("with the legacy labels of a sheet written before ENG-3682", () => {
    const label = "First line Second line";
    const legacyLabel = "First lineSecond line";

    test("keeps writing under the header the sheet already has with the legacy label", () => {
      expect(alignRowToHeaders(["Created At", legacyLabel], [label], ["answer"], [legacyLabel])).toEqual({
        headers: ["Created At", legacyLabel],
        row: ["", "answer"],
        headersChanged: false,
      });
    });

    test("appends the new label when the sheet has neither", () => {
      expect(alignRowToHeaders(["Created At"], [label], ["answer"], [legacyLabel])).toEqual({
        headers: ["Created At", label],
        row: ["", "answer"],
        headersChanged: true,
      });
    });

    test("writes under the new label when the sheet has it", () => {
      expect(alignRowToHeaders([legacyLabel, label], [label], ["answer"], [legacyLabel])).toEqual({
        headers: [legacyLabel, label],
        row: ["", "answer"],
        headersChanged: false,
      });
    });

    test("matches a repeated legacy label by occurrence", () => {
      expect(
        alignRowToHeaders(
          [legacyLabel, legacyLabel],
          [label, label],
          ["first", "second"],
          [legacyLabel, legacyLabel]
        )
      ).toEqual({
        headers: [legacyLabel, legacyLabel],
        row: ["first", "second"],
        headersChanged: false,
      });
    });

    test("keeps two headlines that read alike before the fix in their pre-fix order", () => {
      // The two-paragraph headline and a plain "First lineSecond line" one shared the legacy label: the
      // first took the existing column before the fix, and still does.
      expect(
        alignRowToHeaders([legacyLabel], [label, legacyLabel], ["a", "b"], [legacyLabel, legacyLabel])
      ).toEqual({
        headers: [legacyLabel, legacyLabel],
        row: ["a", "b"],
        headersChanged: true,
      });
    });

    test("appends a further occurrence once the legacy columns are taken", () => {
      expect(
        alignRowToHeaders([legacyLabel], [label, label], ["first", "second"], [legacyLabel, legacyLabel])
      ).toEqual({
        headers: [legacyLabel, label],
        row: ["first", "second"],
        headersChanged: true,
      });
    });
  });
});
