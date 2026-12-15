import { createInMemoryResponseFindMany } from "./__mocks__/response-find-many.mock";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { TCalBooking } from "@formbricks/types/cal-booking";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TClientResponseUpdateInput } from "@formbricks/types/responses";
import { drainDeletionCleanups } from "@/modules/deletion-cleanup/lib/drain";
import { enqueueResponsesDeletionCleanups } from "@/modules/deletion-cleanup/lib/enqueue";
import { enqueueReplacedSignatureFileCleanup } from "@/modules/storage/lib/replaced-signature-files";
import { getOrganization } from "../organization/service";
import { getSurvey } from "../survey/service";
import { getSurveyFilteringValues } from "./filtering-values";
import {
  deleteResponse,
  getResponseDownloadFile,
  getResponseFilteringValues,
  lockResponseForUpdate,
  responseSelection,
  updateResponse,
} from "./service";
import { calculateTtcTotal, getResponsesJson } from "./utils";

vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    response: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    survey: {
      findUnique: vi.fn(),
    },
  },
}));
vi.mock("@/modules/email/lib/email-audit-maintenance", () => ({
  requestEmailAuditErasureRequired: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(),
}));

vi.mock("./utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils")>();
  return {
    ...actual,
    calculateTtcTotal: vi.fn((ttc) => ({
      ...ttc,
      _total: Object.values(ttc as Record<string, number>).reduce((a, b) => a + b, 0),
    })),
    extractSurveyDetails: vi.fn(() => ({
      metaDataFields: [],
      elements: [],
      hiddenFields: [],
      variables: [],
      userAttributes: [],
    })),
    getResponsesJson: vi.fn(() => []),
  };
});

// The export marks contacts the workspace no longer reaches; here the workspace is on `directory-current`.
vi.mock("@/modules/ee/contacts/lib/contact-directory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/contacts/lib/contact-directory")>()),
  getWorkspaceContactDirectoryId: vi.fn(async () => "directory-current"),
}));

vi.mock("./filtering-values", () => ({
  getSurveyFilteringValues: vi.fn(),
}));

vi.mock("../survey/service", () => ({
  getSurvey: vi.fn(() =>
    Promise.resolve({
      id: "survey-123",
      name: "Test Survey",
      workspaceId: "workspace-123",
      isVerifyEmailEnabled: false,
    })
  ),
}));

vi.mock("@/modules/survey/lib/organization", () => ({
  getOrganizationIdFromWorkspaceId: vi.fn(() => Promise.resolve("org-123")),
}));

vi.mock("@/modules/survey/lib/survey", () => ({
  getOrganizationBilling: vi.fn(() => Promise.resolve({ limits: {} })),
}));

vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsQuotasEnabled: vi.fn(() => Promise.resolve(false)),
}));

vi.mock("../organization/service", () => ({
  getOrganization: vi.fn(),
}));

vi.mock("@/modules/deletion-cleanup/lib/enqueue", () => ({
  enqueueResponsesDeletionCleanups: vi.fn(),
}));

vi.mock("@/modules/deletion-cleanup/lib/drain", () => ({
  drainDeletionCleanups: vi.fn().mockResolvedValue({ done: 0, again: 0, failed: 0 }),
}));

vi.mock("@/modules/storage/lib/replaced-signature-files", () => ({
  enqueueReplacedSignatureFileCleanup: vi.fn(),
}));

vi.mock("../utils/file-conversion", () => ({
  convertToCsv: vi.fn(() => Promise.resolve("csv-content")),
  convertToXlsxBuffer: vi.fn(() => Buffer.from("xlsx-content")),
}));

const mockResponseId = "response-123";

/**
 * What the Prisma mocks below actually demand.
 *
 * `vi.mocked(prisma.response.findUnique)` types `mockResolvedValue` against the method's default
 * instantiation, so the `select` at the call site is invisible to it and it asks for the **whole**
 * `Response` model — every scalar, not just the fourteen `responseSelection` names. That is what the
 * `as any` casts here were hiding, and it is why this is spelled as the selection plus the four
 * scalars it deliberately leaves out: `contactId`, `ingestFlags` and `calBookings`, which only
 * `updateResponse`'s pre-read selects (keeping them off every response the module returns), and
 * `notShown` (ENG-6936), read only by the app's results, and `inviteId` (ENG-7789), which no response
 * read publishes yet. Together those are all nineteen columns,
 * and `responseSelection` carries the `contact` and `tags` relations the code under test reads.
 *
 * Worth the indirection because it makes the fixture track the schema: add a column to the model and
 * these tests stop compiling, instead of a cast quietly supplying `undefined` for it.
 */
type MockCurrentResponse = Prisma.ResponseGetPayload<{
  select: typeof responseSelection & {
    contactId: true;
    ingestFlags: true;
    calBookings: true;
    notShown: true;
    inviteId: true;
  };
}>;

const createMockCurrentResponse = (overrides: Partial<MockCurrentResponse> = {}): MockCurrentResponse => ({
  id: mockResponseId,
  createdAt: new Date(),
  updatedAt: new Date(),
  surveyId: "survey-123",
  finished: false,
  endingId: null,
  data: {},
  meta: {},
  ttc: {},
  variables: {},
  contactAttributes: {},
  singleUseId: null,
  language: "en",
  displayId: "display-123",
  outcome: null,
  contact: null,
  tags: [],
  contactId: null,
  ingestFlags: null,
  calBookings: null,
  notShown: null,
  inviteId: null,
  ...overrides,
});

const createMockResponseInput = (
  overrides: Partial<TClientResponseUpdateInput> = {}
): TClientResponseUpdateInput => ({
  finished: false,
  data: {},
  ...overrides,
});

describe("responseSelection", () => {
  // The webhook body and the management sample route spread what this select returns, so a column left
  // out of it is a key missing from the payload rather than a `null` (ENG-6780).
  test("selects the outcome", () => {
    expect(responseSelection.outcome).toBe(true);
  });
});

describe("lockResponseForUpdate", () => {
  // The lock mode, the workspace scope and the blocking behavior are proven against Postgres in
  // response-concurrency.integration.test.ts; this covers the binding and the result mapping.
  const lockingTx = (rows: { finished: boolean }[]) => ({ $queryRaw: vi.fn().mockResolvedValue(rows) });

  test("binds the response and its workspace, and returns the finished flag", async () => {
    const tx = lockingTx([{ finished: true }]);

    await expect(
      lockResponseForUpdate(tx as never, { responseId: "response-1", workspaceId: "workspace-1" })
    ).resolves.toEqual({ finished: true });

    const [, ...values] = tx.$queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    expect(values).toEqual(["response-1", "workspace-1"]);
  });

  test("returns null when the workspace has no such response", async () => {
    await expect(
      lockResponseForUpdate(lockingTx([]) as never, { responseId: "missing", workspaceId: "workspace-1" })
    ).resolves.toBeNull();
  });
});

describe("updateResponse", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("replaced Signature images (ENG-6810)", () => {
    const oldImage = "/storage/ws/private/surveys/survey-123/elements/sig/signature--fid--old.png";

    test("queues the cleanup after the write, against the stored data and the merged data", async () => {
      const currentResponse = createMockCurrentResponse({ data: { sig: oldImage, other: "kept" } });
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(mockResponseId, createMockResponseInput({ data: { sig: "" } }));

      expect(enqueueReplacedSignatureFileCleanup).toHaveBeenCalledExactlyOnceWith(
        prisma,
        { surveyId: "survey-123", previousData: currentResponse.data, nextData: { sig: "", other: "kept" } },
        { bestEffort: true }
      );
      expect(vi.mocked(prisma.response.update).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(enqueueReplacedSignatureFileCleanup).mock.invocationCallOrder[0]
      );
    });

    test("queues on the caller's transaction, where a failure must propagate", async () => {
      const currentResponse = createMockCurrentResponse({ data: { sig: oldImage } });
      const tx = {
        response: {
          findUnique: vi.fn().mockResolvedValue(currentResponse),
          update: vi.fn().mockResolvedValue(currentResponse),
        },
      };

      await updateResponse(mockResponseId, createMockResponseInput({ data: { sig: "" } }), tx as never);

      expect(enqueueReplacedSignatureFileCleanup).toHaveBeenCalledWith(tx, expect.anything(), {
        bestEffort: false,
      });
    });

    test("queues nothing when the update fails", async () => {
      const currentResponse = createMockCurrentResponse({ data: { sig: oldImage } });
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockRejectedValue(new Error("write failed"));

      await expect(
        updateResponse(mockResponseId, createMockResponseInput({ data: { sig: "" } }))
      ).rejects.toThrow("write failed");

      expect(enqueueReplacedSignatureFileCleanup).not.toHaveBeenCalled();
    });

    test("queues nothing for an update that carries no data", async () => {
      const currentResponse = createMockCurrentResponse({ data: { sig: oldImage } });
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(mockResponseId, { finished: true });

      expect(enqueueReplacedSignatureFileCleanup).not.toHaveBeenCalled();
    });
  });

  describe("language canonicalization (ENG-1067)", () => {
    test("canonicalizes a legacy language code on update", async () => {
      const currentResponse = createMockCurrentResponse();
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(mockResponseId, createMockResponseInput({ language: "hi" }));

      expect(prisma.response.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ language: "hi-IN" }) })
      );
    });

    test("preserves the 'default' sentinel and unresolvable codes", async () => {
      const currentResponse = createMockCurrentResponse();
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(mockResponseId, createMockResponseInput({ language: "default" }));
      expect(prisma.response.update).toHaveBeenLastCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ language: "default" }) })
      );

      await updateResponse(mockResponseId, createMockResponseInput({ language: "123" }));
      expect(prisma.response.update).toHaveBeenLastCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ language: "123" }) })
      );
    });
  });

  /**
   * ENG-1845. The flags are the server's verdict on the incoming data, so they are a separate
   * parameter rather than a key on the client-supplied input — a client could otherwise claim there
   * was nothing to report. On a partial write they union by key: this payload's keys take their new
   * verdict, everything else keeps what it had.
   */
  describe("Embedded Data ingest flags", () => {
    const updateArgs = () => vi.mocked(prisma.response.update).mock.calls[0][0] as { data: unknown };

    test("leaves the stored flags untouched when the caller did not run the contract", async () => {
      const currentResponse = createMockCurrentResponse({
        ingestFlags: [{ key: "seats", reason: "coercion_failed" }],
      });
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(mockResponseId, createMockResponseInput({ data: { seats: 12 } }));

      // The authenticated management routes update a response without running the contract, and must
      // not wipe what a client ingest recorded.
      expect(updateArgs().data).not.toHaveProperty("ingestFlags");
    });

    test("persists the flags the contract computed", async () => {
      const currentResponse = createMockCurrentResponse();
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(mockResponseId, createMockResponseInput({ data: { seats: "many" } }), undefined, [
        { key: "seats", reason: "coercion_failed" },
      ]);

      expect(updateArgs().data).toMatchObject({
        ingestFlags: [{ key: "seats", reason: "coercion_failed" }],
      });
    });

    test("clears a stored flag once the same key arrives with a value that coerces", async () => {
      const currentResponse = createMockCurrentResponse({
        ingestFlags: [{ key: "seats", reason: "coercion_failed" }],
      });
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(mockResponseId, createMockResponseInput({ data: { seats: 12 } }), undefined, []);

      // `[]`, not `null`: null stays reserved for "no ingest boundary has written this".
      expect(updateArgs().data).toMatchObject({ ingestFlags: [] });
    });

    test("keeps a stored flag for a key this payload did not write", async () => {
      const currentResponse = createMockCurrentResponse({
        ingestFlags: [{ key: "seats", reason: "coercion_failed" }],
      });
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(
        mockResponseId,
        createMockResponseInput({ data: { plan: "gold" } }),
        undefined,
        []
      );

      expect(updateArgs().data).toMatchObject({
        ingestFlags: [{ key: "seats", reason: "coercion_failed" }],
      });
    });
  });

  describe("TTC merging behavior", () => {
    test("should merge new TTC with existing TTC from previous blocks", async () => {
      const currentResponse = createMockCurrentResponse({
        ttc: { element1: 1000, element2: 2000 },
      });

      const responseInput = createMockResponseInput({
        ttc: { element3: 3000 },
        finished: false,
      });

      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue({
        ...currentResponse,
        ttc: { element1: 1000, element2: 2000, element3: 3000 },
      });

      await updateResponse(mockResponseId, responseInput);

      expect(prisma.response.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            ttc: { element1: 1000, element2: 2000, element3: 3000 },
          }),
        })
      );
    });

    test("should preserve existing TTC when no new TTC is provided", async () => {
      const currentResponse = createMockCurrentResponse({
        ttc: { element1: 1000, element2: 2000 },
      });

      const responseInput = createMockResponseInput({
        finished: false,
      });

      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(mockResponseId, responseInput);

      expect(prisma.response.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            ttc: { element1: 1000, element2: 2000 },
          }),
        })
      );
    });

    test("should calculate total TTC when response is finished", async () => {
      const currentResponse = createMockCurrentResponse({
        ttc: { element1: 1000, element2: 2000 },
      });

      const responseInput = createMockResponseInput({
        ttc: { element3: 3000 },
        finished: true,
      });

      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue({
        ...currentResponse,
        finished: true,
        ttc: { element1: 1000, element2: 2000, element3: 3000, _total: 6000 },
      });

      await updateResponse(mockResponseId, responseInput);

      expect(calculateTtcTotal).toHaveBeenCalledWith({
        element1: 1000,
        element2: 2000,
        element3: 3000,
      });
    });

    test("should not calculate total TTC when response is not finished", async () => {
      const currentResponse = createMockCurrentResponse({
        ttc: { element1: 1000 },
      });

      const responseInput = createMockResponseInput({
        ttc: { element2: 2000 },
        finished: false,
      });

      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue({
        ...currentResponse,
        ttc: { element1: 1000, element2: 2000 },
      });

      await updateResponse(mockResponseId, responseInput);

      expect(calculateTtcTotal).not.toHaveBeenCalled();
    });

    test("should handle empty existing TTC", async () => {
      const currentResponse = createMockCurrentResponse({
        ttc: {},
      });

      const responseInput = createMockResponseInput({
        ttc: { element1: 1000 },
        finished: false,
      });

      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue({
        ...currentResponse,
        ttc: { element1: 1000 },
      });

      await updateResponse(mockResponseId, responseInput);

      expect(prisma.response.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            ttc: { element1: 1000 },
          }),
        })
      );
    });

    test("should handle null existing TTC", async () => {
      const currentResponse = createMockCurrentResponse({
        ttc: null,
      });

      const responseInput = createMockResponseInput({
        ttc: { element1: 1000 },
        finished: false,
      });

      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue({
        ...currentResponse,
        ttc: { element1: 1000 },
      });

      await updateResponse(mockResponseId, responseInput);

      expect(prisma.response.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            ttc: { element1: 1000 },
          }),
        })
      );
    });

    test("should overwrite existing element TTC with new value for same element", async () => {
      const currentResponse = createMockCurrentResponse({
        ttc: { element1: 1000 },
      });

      const responseInput = createMockResponseInput({
        ttc: { element1: 1500 },
        finished: false,
      });

      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue({
        ...currentResponse,
        ttc: { element1: 1500 },
      });

      await updateResponse(mockResponseId, responseInput);

      expect(prisma.response.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            ttc: { element1: 1500 },
          }),
        })
      );
    });
  });

  describe("data merging behavior", () => {
    test("should merge new data with existing data", async () => {
      const currentResponse = createMockCurrentResponse({
        data: { question1: "answer1" },
      });

      const responseInput = createMockResponseInput({
        data: { question2: "answer2" },
        finished: false,
      });

      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue({
        ...currentResponse,
        data: { question1: "answer1", question2: "answer2" },
      });

      await updateResponse(mockResponseId, responseInput);

      expect(prisma.response.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            data: { question1: "answer1", question2: "answer2" },
          }),
        })
      );
    });

    test("preserves stored data and language when the input omits them", async () => {
      // The management API accepts partial bodies (e.g. `{ "finished": true }`), so `data` and
      // `language` can both be absent. Absent must mean "leave the stored column alone" — never
      // overwrite it with an empty value (ENG-2425).
      const currentResponse = createMockCurrentResponse({
        data: { question1: "answer1" },
        language: "de-DE",
      }) as unknown as NonNullable<Awaited<ReturnType<typeof prisma.response.findUnique>>>;

      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(mockResponseId, { finished: true });

      expect(prisma.response.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            finished: true,
            data: { question1: "answer1" },
            // undefined is a Prisma no-op; null or "" would wipe the stored language
            language: undefined,
          }),
        })
      );
    });
  });

  describe("variables merging behavior", () => {
    test("should merge new variables with existing variables", async () => {
      const currentResponse = createMockCurrentResponse({
        variables: { var1: "value1" },
      });

      const responseInput = createMockResponseInput({
        variables: { var2: "value2" },
        finished: false,
      });

      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue({
        ...currentResponse,
        variables: { var1: "value1", var2: "value2" },
      });

      await updateResponse(mockResponseId, responseInput);

      expect(prisma.response.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            variables: { var1: "value1", var2: "value2" },
          }),
        })
      );
    });
  });

  describe("error handling", () => {
    test("should throw ResourceNotFoundError when response does not exist", async () => {
      vi.mocked(prisma.response.findUnique).mockResolvedValue(null);

      const responseInput = createMockResponseInput();

      await expect(updateResponse(mockResponseId, responseInput)).rejects.toThrow(ResourceNotFoundError);
    });

    test("should throw DatabaseError on Prisma errors", async () => {
      const currentResponse = createMockCurrentResponse();
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("Database error", {
          code: "P2002",
          clientVersion: "5.0.0",
        })
      );

      const responseInput = createMockResponseInput();

      await expect(updateResponse(mockResponseId, responseInput)).rejects.toThrow(DatabaseError);
    });

    test("should throw ResourceNotFoundError when response is deleted during update", async () => {
      const currentResponse = createMockCurrentResponse();
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("Record to update not found", {
          code: PrismaErrorType.RecordNotFound,
          clientVersion: "5.0.0",
        })
      );

      const responseInput = createMockResponseInput();

      await expect(updateResponse(mockResponseId, responseInput)).rejects.toThrow(ResourceNotFoundError);
    });

    test("should throw ResourceNotFoundError when Prisma reports a missing response record", async () => {
      const currentResponse = createMockCurrentResponse();
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("Record does not exist", {
          code: PrismaErrorType.RecordNotFound,
          clientVersion: "5.0.0",
        })
      );

      const responseInput = createMockResponseInput();

      await expect(updateResponse(mockResponseId, responseInput)).rejects.toThrow(ResourceNotFoundError);
    });
  });
});

describe("deleteResponse", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(enqueueResponsesDeletionCleanups).mockResolvedValue({ drainNowIds: ["cln-1"] });
  });

  // The survey's only upload element was deleted, so no current element id matches the answer it left.
  // Its key is filed under the response's own survey, which is what makes the file this response's to
  // delete; matching on current element ids alone orphaned it in storage for good.
  test("queues file and Hub cleanup in the transaction and drains the files after commit", async () => {
    const ownFile = "/storage/workspace-123/private/surveys/survey-123/elements/removed-upload/a.png";
    const deletedRow = {
      ...createMockCurrentResponse({ displayId: null, data: { "removed-upload": [ownFile] } }),
      quotaLinks: [],
    };
    const tx = {
      response: { delete: vi.fn().mockResolvedValue(deletedRow) },
      survey: {
        findUnique: vi.fn().mockResolvedValue({
          blocks: [],
          questions: [],
          workspaceId: "workspace-123",
          workspace: { organizationId: "org-123" },
        }),
      },
    };
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(tx as never));

    await deleteResponse(mockResponseId);

    expect(tx.survey.findUnique).toHaveBeenCalledWith({
      where: { id: "survey-123" },
      select: {
        blocks: true,
        questions: true,
        workspaceId: true,
        workspace: { select: { organizationId: true } },
      },
    });
    expect(enqueueResponsesDeletionCleanups).toHaveBeenCalledWith(tx, {
      organizationId: "org-123",
      workspaceId: "workspace-123",
      surveys: [{ surveyId: "survey-123", responseIds: [mockResponseId], fileUrls: [ownFile] }],
    });
    expect(drainDeletionCleanups).toHaveBeenCalledWith({ ids: ["cln-1"] });
  });

  test("rolls back the delete when cleanup cannot be queued, and drains nothing", async () => {
    const deletedRow = {
      ...createMockCurrentResponse({ displayId: null, data: {} }),
      quotaLinks: [],
    };
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) =>
      callback({
        response: { delete: vi.fn().mockResolvedValue(deletedRow) },
        survey: {
          findUnique: vi.fn().mockResolvedValue({
            blocks: [],
            questions: [],
            workspaceId: "workspace-123",
            workspace: { organizationId: "org-123" },
          }),
        },
      } as never)
    );
    vi.mocked(enqueueResponsesDeletionCleanups).mockRejectedValueOnce(new Error("queue unavailable"));

    await expect(deleteResponse(mockResponseId)).rejects.toThrow("queue unavailable");

    expect(drainDeletionCleanups).not.toHaveBeenCalled();
  });
});

describe("getResponseDownloadFile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.response.findMany, { partial: true }).mockResolvedValue([]);
  });

  test("forwards the organization display time zone to getResponsesJson", async () => {
    vi.mocked(getOrganization, { partial: true }).mockResolvedValue({ displayTimeZone: "Asia/Manila" });

    await getResponseDownloadFile("survey-123", "csv");

    expect(getResponsesJson).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      false,
      "Asia/Manila"
    );
  });

  test("defaults to UTC when the organization has no display time zone", async () => {
    vi.mocked(getOrganization, { partial: true }).mockResolvedValue({ displayTimeZone: null });

    await getResponseDownloadFile("survey-123", "csv");

    expect(getResponsesJson).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      false,
      "UTC"
    );
  });

  test("exports every response once across batches when ids differ from createdAt order", async () => {
    // 3,100 responses, so the export needs two 3,000-row batches. Ids follow insertion order but
    // createdAt does not, as with imported responses.
    const start = Date.UTC(2026, 0, 1);
    const rows = Array.from({ length: 3100 }, (_, i) => ({
      id: `response-${String(i).padStart(4, "0")}`,
      createdAt: new Date(start + ((i * 7919) % 3100) * 1000),
      contact: null,
      tags: [],
      quotaLinks: [],
    }));
    vi.mocked(prisma.response.findMany).mockImplementation(createInMemoryResponseFindMany(rows) as never);

    await getResponseDownloadFile("survey-123", "csv");

    const exportedIds = vi.mocked(getResponsesJson).mock.calls[0][1].map((response) => response.id);
    expect(prisma.response.findMany).toHaveBeenCalledTimes(2);
    expect(exportedIds).toHaveLength(rows.length);
    expect(new Set(exportedIds).size).toBe(rows.length);
  });

  // Decision 8: the contact's current userId belongs to the directory it sits in.
  test("exports no current userId for a contact the workspace no longer reaches", async () => {
    const contactIn = (id: string, directoryId: string) => ({
      id,
      directoryId,
      attributes: [{ attributeKey: { key: "userId" }, value: `user-of-${id}` }],
    });
    vi.mocked(prisma.response.findMany, { partial: true }).mockResolvedValue([
      {
        id: "response-reached",
        createdAt: new Date("2026-11-02T00:00:00Z"),
        contact: contactIn("contact-reached", "directory-current"),
        contactAttributes: { userId: "saved-reached" },
        tags: [],
        quotaLinks: [],
      },
      {
        id: "response-left",
        createdAt: new Date("2026-11-01T00:00:00Z"),
        contact: contactIn("contact-left", "directory-old"),
        contactAttributes: { userId: "saved-left" },
        tags: [],
        quotaLinks: [],
      },
    ] as never);

    await getResponseDownloadFile("survey-123", "csv");

    const exported = vi.mocked(getResponsesJson).mock.calls[0][1];
    expect(exported.map(({ contact, contactAttributes }) => ({ contact, contactAttributes }))).toEqual([
      {
        contact: { id: "contact-reached", userId: "user-of-contact-reached" },
        contactAttributes: { userId: "saved-reached" },
      },
      { contact: { id: "contact-left", unavailable: true }, contactAttributes: { userId: "saved-left" } },
    ]);
  });
});

/**
 * The details a Cal.com element reported live in `Response.calBookings`, by Question ID. An update merges
 * them the way it merges `data`: a booking in the payload replaces that question's stored one, and the
 * other questions' bookings stay.
 */
describe("updateResponse — Cal.com booking details", () => {
  const first = { status: "booked", startTime: "2026-11-05T10:00:00.000Z" } as const;
  const second = { status: "booked", startTime: "2026-11-06T09:00:00.000Z" } as const;
  const updateArgs = () => vi.mocked(prisma.response.update).mock.calls[0][0] as { data: unknown };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  /** `stored` bookings sit beside the `booked` answers they belong to, as a real response holds them. */
  const run = async (stored: Record<string, TCalBooking> | null, input: TClientResponseUpdateInput) => {
    const storedData = Object.fromEntries(Object.keys(stored ?? {}).map((id) => [id, "booked"]));
    const currentResponse = createMockCurrentResponse({ calBookings: stored, data: storedData });
    const {
      calBookings: _calBookings,
      ingestFlags: _ingestFlags,
      notShown: _notShown,
      ...returned
    } = currentResponse;
    vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
    // The update's own `select` has no `calBookings`, so that is what the database hands back.
    vi.mocked(prisma.response.update).mockResolvedValue(returned as never);
    return updateResponse(mockResponseId, input);
  };

  test("reads the stored column for the merge, and does not return it", async () => {
    const result = await run(null, createMockResponseInput());

    expect(vi.mocked(prisma.response.findUnique).mock.calls[0][0]).toMatchObject({
      select: { calBookings: true },
    });
    expect(vi.mocked(prisma.response.update).mock.calls[0][0]).toMatchObject({
      select: expect.not.objectContaining({ calBookings: true }),
    });
    expect(result).not.toHaveProperty("calBookings");
  });

  test("keeps the stored bookings of other questions and adds the new one", async () => {
    await run(
      { cal1: first },
      createMockResponseInput({ data: { cal2: "booked" }, calBookings: { cal2: second } })
    );

    expect(updateArgs().data).toMatchObject({ calBookings: { cal1: first, cal2: second } });
  });

  test("a new booking for the same question replaces the stored one", async () => {
    await run(
      { cal1: first },
      createMockResponseInput({ data: { cal1: "booked" }, calBookings: { cal1: second } })
    );

    expect(updateArgs().data).toMatchObject({ calBookings: { cal1: second } });
  });

  test("leaves the column untouched when the payload carries no booking", async () => {
    await run({ cal1: first }, createMockResponseInput({ data: { q1: "answer" } }));

    expect(updateArgs().data).not.toHaveProperty("calBookings");
  });

  describe("a question the not-shown record lists", () => {
    const notShown = { elements: ["cal1"] };

    beforeEach(() => {
      vi.mocked(prisma.survey.findUnique).mockResolvedValue({
        blocks: [{ id: "b1", elements: [{ id: "cal1" }, { id: "cal2" }] }],
      } as never);
    });

    test("loses its stored booking with its answer, though the payload carries no booking", async () => {
      await run({ cal1: first, cal2: second }, createMockResponseInput({ notShown }));

      expect(updateArgs().data).toMatchObject({ data: { cal2: "booked" }, calBookings: { cal2: second } });
      expect((updateArgs().data as { calBookings: object }).calBookings).not.toHaveProperty("cal1");
    });

    test("does not store a booking the same payload carries for it", async () => {
      await run(
        null,
        createMockResponseInput({ notShown, data: { cal1: "booked" }, calBookings: { cal1: first } })
      );

      expect((updateArgs().data as { calBookings: object }).calBookings).toEqual({});
    });
  });
});

describe("getResponseFilteringValues", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("derives the values from the loaded survey without reading every response (ENG-3755)", async () => {
    const values = {
      contactAttributes: {},
      meta: {},
      hiddenFields: {},
      reservedValues: {},
      variableValues: {},
    };
    vi.mocked(getSurveyFilteringValues).mockResolvedValue(values);

    await expect(getResponseFilteringValues("survey-123")).resolves.toBe(values);

    expect(getSurvey).toHaveBeenCalledWith("survey-123");
    expect(getSurveyFilteringValues).toHaveBeenCalledWith(expect.objectContaining({ id: "survey-123" }));
    expect(prisma.response.findMany).not.toHaveBeenCalled();
  });

  test("throws ResourceNotFoundError and queries nothing when the survey does not exist", async () => {
    vi.mocked(getSurvey).mockResolvedValueOnce(null);

    await expect(getResponseFilteringValues("survey-missing")).rejects.toThrow(ResourceNotFoundError);
    expect(getSurveyFilteringValues).not.toHaveBeenCalled();
  });

  test("maps Prisma errors to DatabaseError", async () => {
    vi.mocked(getSurveyFilteringValues).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("boom", { code: "P2010", clientVersion: "test" })
    );

    await expect(getResponseFilteringValues("survey-123")).rejects.toThrow(DatabaseError);
  });
});
