import {
  RESPONSE_ID,
  SCOPE,
  mockDeleteFiles,
  mockDrain,
  mockEnqueue,
  mockFindFirst,
  mockReduceQuotas,
  mockSurveyFindMany,
  mockTransaction,
  mockTxDeleteMany,
  mockTxDisplayDeleteMany,
  mockTxFindMany,
  mockTxSurveyMany,
  mockTxWorkspace,
} from "./__mocks__/service-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { POST_COMMIT_DRAIN_WAIT_MS } from "@/modules/deletion-cleanup/lib/drain-after-commit";
import { deleteScopedResponses, getResponseWorkspaceId, getV3ResponseSurveys } from "./service";

describe("getResponseWorkspaceId", () => {
  beforeEach(() => vi.clearAllMocks());

  test("resolves the owning workspace through the survey", async () => {
    mockFindFirst.mockResolvedValue({ survey: { workspaceId: "ws_9" } });

    await expect(getResponseWorkspaceId(RESPONSE_ID)).resolves.toBe("ws_9");
  });

  test("answers null for an unknown response, leaving the 403 to the caller", async () => {
    mockFindFirst.mockResolvedValue(null);

    await expect(getResponseWorkspaceId(RESPONSE_ID)).resolves.toBeNull();
  });

  test("rethrows a database failure", async () => {
    mockFindFirst.mockRejectedValue(new Error("connection reset"));

    await expect(getResponseWorkspaceId(RESPONSE_ID)).rejects.toThrow("connection reset");
  });
});

/**
 * The batch path's own unit tests. Its behaviour against real SQL — scope-filtering, the authoritative
 * count, the FK-safe ordering — is proven in `service.integration.test.ts`, which is the only place it
 * can be. These cover the parts that are ours rather than Postgres's: what goes into each statement,
 * how the survey reads are grouped, and what comes back.
 */
describe("deleteScopedResponses", () => {
  const BATCH_IDS = ["clrsaaaaaaaaaaaaaaaaaaaa", "clrsbbbbbbbbbbbbbbbbbbbb"];

  /** A tx exposing the statements the batch issues, and the cleanup queue's two steps. */
  const runBatch = (
    rows: Record<string, unknown>[],
    { count = rows.length, surveys = [{ id: "svy_1", blocks: [], questions: [] }] } = {}
  ) => {
    mockTxFindMany.mockResolvedValue(rows);
    mockTxDeleteMany.mockResolvedValue({ count });
    mockTxSurveyMany.mockResolvedValue(surveys);
    mockTxDisplayDeleteMany.mockResolvedValue({ count: 0 });
    mockTxWorkspace.mockResolvedValue({ organizationId: "org_1" });
    mockEnqueue.mockResolvedValue({ drainNowIds: ["cln_1"] });
    mockDrain.mockResolvedValue({ done: 1, again: 0, failed: 0 });
    mockTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(batchTx));
  };
  const batchTx = {
    response: { findMany: mockTxFindMany, deleteMany: mockTxDeleteMany },
    survey: { findMany: mockTxSurveyMany },
    display: { deleteMany: mockTxDisplayDeleteMany },
    workspace: { findUniqueOrThrow: mockTxWorkspace },
  };

  const row = (over: Record<string, unknown> = {}) => ({
    id: BATCH_IDS[0],
    displayId: null,
    data: {},
    surveyId: "svy_1",
    ...over,
  });

  beforeEach(() => vi.clearAllMocks());

  /**
   * The security core. Both statements must carry the scope: the read alone would let the delete take
   * ids the caller cannot see, and the delete alone would report a count for rows it never read.
   */
  test("scopes both the read and the delete by workspace", async () => {
    runBatch([row()]);

    await deleteScopedResponses(BATCH_IDS, SCOPE);

    expect(mockTxFindMany.mock.calls[0][0].where).toStrictEqual({
      id: { in: BATCH_IDS },
      survey: { workspaceId: "ws_1" },
    });
    // Still scoped, and narrowed to the rows read, so only rows whose files were collected are deleted.
    expect(mockTxDeleteMany.mock.calls[0][0].where).toStrictEqual({
      AND: [{ id: { in: BATCH_IDS }, survey: { workspaceId: "ws_1" } }, { id: { in: [row().id] } }],
    });
  });

  /**
   * `deleteMany` knows what it removed; the earlier read does not. A concurrent caller can take a row
   * in between, and reporting the read's length would then overstate the deletion.
   */
  test("reports the delete's own count, not the number of rows read", async () => {
    runBatch([row({ id: BATCH_IDS[0] }), row({ id: BATCH_IDS[1] })], { count: 1 });

    await expect(deleteScopedResponses(BATCH_IDS, SCOPE)).resolves.toMatchObject({ deleted: 1 });
  });

  test("short-circuits without deleting or queueing anything when nothing is in scope", async () => {
    runBatch([]);

    await expect(deleteScopedResponses(BATCH_IDS, SCOPE)).resolves.toStrictEqual({
      deleted: 0,
      deletedIds: [],
    });
    expect(mockTxDeleteMany).not.toHaveBeenCalled();
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(mockDrain).toHaveBeenCalledWith({ ids: [] });
  });

  /**
   * One read per distinct survey, not per response. At the 100-id cap the per-row form would be 100
   * queries to collect a handful of file-upload element ids.
   */
  test("reads each distinct survey once, however many responses reference it", async () => {
    runBatch([row({ surveyId: "svy_1" }), row({ surveyId: "svy_1" }), row({ surveyId: "svy_2" })], {
      surveys: [
        { id: "svy_1", blocks: [], questions: [] },
        { id: "svy_2", blocks: [], questions: [] },
      ],
    });

    await deleteScopedResponses(BATCH_IDS, SCOPE);

    expect(mockTxSurveyMany).toHaveBeenCalledTimes(1);
    expect(mockTxSurveyMany.mock.calls[0][0].where).toStrictEqual({ id: { in: ["svy_1", "svy_2"] } });
  });

  test("removes the linked displays, and skips the statement when there are none", async () => {
    runBatch([row({ displayId: "cldp_1" }), row({ displayId: null })]);

    await deleteScopedResponses(BATCH_IDS, SCOPE);

    expect(mockTxDisplayDeleteMany).toHaveBeenCalledWith({ where: { id: { in: ["cldp_1"] } } });

    vi.clearAllMocks();
    runBatch([row({ displayId: null })]);
    await deleteScopedResponses(BATCH_IDS, SCOPE);
    expect(mockTxDisplayDeleteMany).not.toHaveBeenCalled();
  });

  /**
   * Files and Hub records go through the cleanup queue, written in the delete's own transaction: a
   * delete that commits always gets its cleanup, retried until done. Only the files are drained at once.
   */
  test("queues each survey's files and Hub records in the delete's transaction, then drains the files", async () => {
    const order: string[] = [];
    runBatch(
      [
        row({ id: BATCH_IDS[0], surveyId: "svy_1", data: { screenshots: ["https://s/a.png"] } }),
        row({ id: BATCH_IDS[1], surveyId: "svy_2", data: { screenshots: ["https://s/b.png"] } }),
      ],
      {
        surveys: [
          { id: "svy_1", blocks: [], questions: [] },
          { id: "svy_2", blocks: [], questions: [] },
        ],
      }
    );
    mockEnqueue.mockImplementation(() => {
      order.push("enqueue");
      return Promise.resolve({ drainNowIds: ["cln_1", "cln_2"] });
    });
    mockTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
      const out = await fn(batchTx);
      order.push("commit");
      return out;
    });
    mockDrain.mockImplementation(() => {
      order.push("drain");
      return Promise.resolve();
    });

    await expect(deleteScopedResponses(BATCH_IDS, SCOPE)).resolves.toStrictEqual({
      deleted: 2,
      deletedIds: BATCH_IDS,
    });

    expect(order).toStrictEqual(["enqueue", "commit", "drain"]);
    expect(mockTxWorkspace).toHaveBeenCalledWith({ where: { id: "ws_1" }, select: { organizationId: true } });
    expect(mockEnqueue).toHaveBeenCalledWith(batchTx, {
      organizationId: "org_1",
      workspaceId: "ws_1",
      surveys: [
        { surveyId: "svy_1", responseIds: [BATCH_IDS[0]], fileUrls: ["https://s/a.png"] },
        { surveyId: "svy_2", responseIds: [BATCH_IDS[1]], fileUrls: ["https://s/b.png"] },
      ],
    });
    expect(mockDrain).toHaveBeenCalledWith({ ids: ["cln_1", "cln_2"] });
    // No storage call outside the queue any more.
    expect(mockDeleteFiles).not.toHaveBeenCalled();
  });

  // Each row is bound to its own survey: svy_1's removed-element upload goes, but the same key in a
  // svy_2 response is another survey's file and stays.
  test("queues removed-element uploads by each row's own survey id", async () => {
    const svy1File = "/storage/ws_1/private/surveys/svy_1/elements/removed/a.png";
    runBatch(
      [
        row({ id: BATCH_IDS[0], surveyId: "svy_1", data: { removed: [svy1File] } }),
        row({ id: BATCH_IDS[1], surveyId: "svy_2", data: { removed: [svy1File] } }),
      ],
      {
        surveys: [
          { id: "svy_1", blocks: [], questions: [] },
          { id: "svy_2", blocks: [], questions: [] },
        ],
      }
    );

    await deleteScopedResponses(BATCH_IDS, SCOPE);

    expect(mockEnqueue.mock.calls[0][1].surveys).toStrictEqual([
      { surveyId: "svy_1", responseIds: [BATCH_IDS[0]], fileUrls: [svy1File] },
      { surveyId: "svy_2", responseIds: [BATCH_IDS[1]], fileUrls: [] },
    ]);
  });

  test("still succeeds when draining the files fails: the queue keeps them for the drain job", async () => {
    runBatch([row({ data: { screenshots: ["https://s/a.png"] } })]);
    mockDrain.mockRejectedValue(new Error("storage down"));

    await expect(deleteScopedResponses(BATCH_IDS, SCOPE)).resolves.toMatchObject({ deleted: 1 });
  });

  test("answers once the cleanup wait runs out, leaving a stalled drain's rows to the drain job", async () => {
    vi.useFakeTimers();
    try {
      runBatch([row({ data: { screenshots: ["https://s/a.png"] } })]);
      // Storage accepted the connection and never answers.
      mockDrain.mockReturnValue(new Promise(() => {}));

      const result = deleteScopedResponses(BATCH_IDS, SCOPE);
      await vi.advanceTimersByTimeAsync(POST_COMMIT_DRAIN_WAIT_MS);

      await expect(result).resolves.toMatchObject({ deleted: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  test("rolls back with nothing deleted when queueing the cleanup fails", async () => {
    runBatch([row()]);
    mockEnqueue.mockRejectedValue(new Error("insert failed"));

    await expect(deleteScopedResponses(BATCH_IDS, SCOPE)).rejects.toThrow("insert failed");
    expect(mockDrain).not.toHaveBeenCalled();
  });

  /**
   * The catch must rethrow, not absorb. Swallowing here would surface as `deleted: 0` — a 200 telling
   * the caller nothing matched, when in fact the transaction failed and rows may still be there.
   */
  test("propagates a failed transaction instead of reporting nothing deleted", async () => {
    mockTransaction.mockRejectedValue(new Error("connection reset"));

    await expect(deleteScopedResponses(BATCH_IDS, SCOPE)).rejects.toThrow("connection reset");
  });

  /** Same decision as the single delete, and a batch would multiply the damage by up to 100. */
  test("never shrinks a configured quota limit", async () => {
    runBatch([row()]);

    await deleteScopedResponses(BATCH_IDS, SCOPE);

    expect(mockReduceQuotas).not.toHaveBeenCalled();
  });
});

/**
 * `Survey.blocks` is `Json[] @default([])` and `ZSurvey.blocks` uses `.prefault([])`, so a row with
 * empty `blocks` and populated `questions` is representable and schema-valid — the blocks migration
 * having run is not a guarantee one cannot be met. The answer plan is built from `blocks` alone, so
 * such a survey would report every stored answer as `elementNotInSurvey`: a live survey's answers
 * returned as orphans.
 */
describe("legacy surveys whose blocks were never backfilled", () => {
  const legacyQuestion = {
    id: "clq1aaaaaaaaaaaaaaaaaaaa",
    type: "openText",
    headline: { default: "How did it go?" },
    required: false,
    inputType: "text",
    charLimit: {},
  };

  const surveyRow = (over: Record<string, unknown>) => ({
    id: "clsv1111111111111111111a",
    name: "Legacy",
    workspaceId: "ws_1",
    updatedAt: new Date("2026-09-01T00:00:00.000Z"),
    blocks: [],
    questions: [],
    languages: [],
    embeddedDataLinks: [],
    ...over,
  });

  test("blocks are derived from questions when the column is empty", async () => {
    mockSurveyFindMany
      .mockResolvedValueOnce([surveyRow({})])
      .mockResolvedValueOnce([{ id: "clsv1111111111111111111a", questions: [legacyQuestion] }]);

    const surveys = await getV3ResponseSurveys(["clsv1111111111111111111a"]);
    const derived = surveys.get("clsv1111111111111111111a");

    expect(derived?.blocks.length).toBeGreaterThan(0);
    expect(JSON.stringify(derived?.blocks)).toContain(legacyQuestion.id);
  });

  /** A migrated survey must not be re-derived — the stored blocks are the source of truth. */
  /**
   * The rescue costs nothing on the common path: a page whose surveys all have blocks issues no
   * second query at all.
   */
  test("a survey that already has blocks is left alone, and costs no extra query", async () => {
    const blocks = [{ id: "blk", name: "B", elements: [] }];
    mockSurveyFindMany.mockResolvedValueOnce([surveyRow({ blocks })]);

    const surveys = await getV3ResponseSurveys(["clsv1111111111111111111a"]);

    expect(surveys.get("clsv1111111111111111111a")?.blocks).toEqual(blocks);
    expect(mockSurveyFindMany).toHaveBeenCalledTimes(1);
  });

  test("a survey with neither blocks nor questions stays empty rather than throwing", async () => {
    mockSurveyFindMany
      .mockResolvedValueOnce([surveyRow({})])
      .mockResolvedValueOnce([{ id: "clsv1111111111111111111a", questions: [] }]);

    const surveys = await getV3ResponseSurveys(["clsv1111111111111111111a"]);

    expect(surveys.get("clsv1111111111111111111a")?.blocks).toEqual([]);
  });
});
