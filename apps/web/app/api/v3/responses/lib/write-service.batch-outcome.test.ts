import {
  mockDrainCleanups,
  mockEnqueueOutcomeCleanups,
  mockEvaluateQuotas,
  mockLoadQuotaContext,
  mockLoggerError,
  mockResponseFindFirst,
  mockResponseFindMany,
  mockSurveyFindUnique,
  mockTransaction,
  readbackRow,
  runTx,
  survey,
  txStub,
} from "./__mocks__/write-service-setup";
import { describe, expect, test, vi } from "vitest";
import {
  INLINE_DRAIN_WAIT_MS,
  getSurveyForV3Write,
  listScopedResponseSurveyRefs,
  readbackV3Response,
  setScopedResponsesOutcome,
  updateScopedResponse,
} from "./write-service";

describe("updateScopedResponse — what actually reaches Prisma", () => {
  test("quota definitions are read before the transaction opens and handed to the evaluator (ENG-3285)", async () => {
    const quotaContext = { quotas: [], survey: { id: survey.id } };
    mockLoadQuotaContext.mockResolvedValueOnce(quotaContext);
    runTx(txStub());

    await updateScopedResponse({
      responseId: "clrs1",
      workspaceId: survey.workspaceId,
      survey,
      patch: { finished: true },
    });

    expect(mockLoadQuotaContext).toHaveBeenCalledWith(survey.id);
    expect(mockLoadQuotaContext.mock.invocationCallOrder[0]).toBeLessThan(
      mockTransaction.mock.invocationCallOrder[0]
    );
    expect(mockEvaluateQuotas).toHaveBeenCalledWith(expect.objectContaining({ quotaContext }));
  });

  /** A bare id is how a caller reaches another tenant's response; the scope goes in the `where`. */
  test("the update is scoped by workspace, never by id alone", async () => {
    const tx = runTx(txStub());

    await updateScopedResponse({
      responseId: "clrs1",
      workspaceId: survey.workspaceId,
      survey,
      patch: { finished: true },
    });

    expect(tx.response.update.mock.calls[0][0].where).toEqual({
      id: "clrs1",
      survey: { workspaceId: survey.workspaceId },
    });
  });

  /**
   * Spreading an absent key as `undefined` is the difference between "leave it" and "null it" for a
   * nullable column, and `endingId` and `language` are both nullable.
   */
  test("a key the payload omits does not appear in the update at all", async () => {
    const tx = runTx(txStub());

    await updateScopedResponse({
      responseId: "clrs1",
      workspaceId: survey.workspaceId,
      survey,
      patch: { finished: true },
    });

    // Finishing also ends the browser's continue key (ADR 0124).
    expect(tx.response.update.mock.calls[0][0].data).toEqual({ finished: true, continueKeyHash: null });
  });

  test("an explicit null does reach the update", async () => {
    const tx = runTx(txStub());

    await updateScopedResponse({
      responseId: "clrs1",
      workspaceId: survey.workspaceId,
      survey,
      patch: { endingId: null },
    });

    expect(tx.response.update.mock.calls[0][0].data).toEqual({ endingId: null });
  });

  test.each(["lowQuality", null] as const)("outcome %s reaches the update", async (outcome) => {
    const tx = runTx(txStub());

    await updateScopedResponse({
      responseId: "clrs1",
      workspaceId: survey.workspaceId,
      survey,
      patch: { outcome },
    });

    expect(tx.response.update.mock.calls[0][0].data).toEqual({ outcome });
  });

  /** `tags` is the complete set, so the join rows are cleared and rewritten rather than added to. */
  test("patching tags replaces the set", async () => {
    const tx = runTx(txStub({ tag: { findMany: vi.fn().mockResolvedValue([{ id: "cltg1" }]) } }));

    await updateScopedResponse({
      responseId: "clrs1",
      workspaceId: survey.workspaceId,
      survey,
      patch: { tagIds: ["cltg1"] },
    });

    expect(tx.response.update.mock.calls[0][0].data.tags).toEqual({
      deleteMany: {},
      create: [{ tag: { connect: { id: "cltg1", workspaceId: survey.workspaceId } } }],
    });
  });

  /**
   * Not only on a patch that finishes the response: for a quota with `countPartialSubmissions: false`
   * the link row is written once the response is finished, so a create-only evaluation under-counts.
   */
  test("quotas are evaluated on every patch", async () => {
    runTx(txStub());

    await updateScopedResponse({
      responseId: "clrs1",
      workspaceId: survey.workspaceId,
      survey,
      patch: { data: { q1: "typo fixed" } },
    });

    expect(mockEvaluateQuotas).toHaveBeenCalledTimes(1);
  });
});

describe("scoped reads", () => {
  test("a survey read for a write carries its inlined embedded fields", async () => {
    mockSurveyFindUnique.mockResolvedValueOnce({ id: survey.id, workspaceId: survey.workspaceId });

    await expect(getSurveyForV3Write(survey.id)).resolves.toMatchObject({ embeddedFields: [] });
  });

  test("a survey that does not exist resolves to null rather than throwing", async () => {
    mockSurveyFindUnique.mockResolvedValueOnce(null);

    await expect(getSurveyForV3Write(survey.id)).resolves.toBeNull();
  });

  test("the read-back is scoped by workspace", async () => {
    mockResponseFindFirst.mockResolvedValueOnce(readbackRow());

    await readbackV3Response("clrs1", { workspaceId: survey.workspaceId });

    expect(mockResponseFindFirst.mock.calls[0][0].where).toEqual({
      id: "clrs1",
      survey: { workspaceId: survey.workspaceId },
    });
  });
});

describe("the batch outcome write", () => {
  const WORKSPACE_ID = survey.workspaceId;
  const IDS = ["clrs000000000000000000001", "clrs000000000000000000002", "clrs000000000000000000003"];
  const batchTx = (rows: { id: string; surveyId: string; outcome: string | null }[]) => {
    const tx = {
      response: { findMany: vi.fn().mockResolvedValue(rows), updateMany: vi.fn() },
      workspace: { findUniqueOrThrow: vi.fn().mockResolvedValue({ organizationId: "clorg" }) },
    };
    mockTransaction.mockImplementationOnce(async (fn: (client: unknown) => Promise<unknown>) => fn(tx));
    return tx;
  };

  test("the ids in scope are listed with their survey, filtered by workspace and visibility", async () => {
    mockResponseFindMany.mockResolvedValueOnce([{ id: IDS[0], surveyId: survey.id }]);

    const refs = await listScopedResponseSurveyRefs(IDS, {
      workspaceId: WORKSPACE_ID,
      visibleSurveyWhere: { id: "visible" },
    });

    expect(refs).toEqual([{ id: IDS[0], surveyId: survey.id }]);
    expect(mockResponseFindMany.mock.calls[0][0].where).toEqual({
      id: { in: IDS },
      survey: { workspaceId: WORKSPACE_ID, AND: [{ id: "visible" }] },
    });
  });

  test("only the responses whose outcome differs are written, scoped by workspace", async () => {
    const tx = batchTx([
      { id: IDS[0], surveyId: survey.id, outcome: null },
      { id: IDS[1], surveyId: survey.id, outcome: "lowQuality" },
    ]);
    mockResponseFindMany.mockResolvedValueOnce([readbackRow({ id: IDS[0] })]);

    const result = await setScopedResponsesOutcome(IDS, "lowQuality", { workspaceId: WORKSPACE_ID });

    expect(tx.response.updateMany).toHaveBeenCalledTimes(1);
    const { where, data } = tx.response.updateMany.mock.calls[0][0];
    expect(data).toEqual({ outcome: "lowQuality" });
    expect(where.id).toEqual({ in: [IDS[0]] });
    expect(JSON.stringify(where.survey)).toContain(WORKSPACE_ID);
    // Matched counts everything in scope, including what already carried the outcome: a retry of the
    // same batch reports the same number.
    expect(result.matched).toBe(2);
    expect(result.changes).toEqual([{ id: IDS[0], surveyId: survey.id, previous: null }]);
    expect(result.rows).toHaveLength(1);
  });

  test("a restore clears the outcome and remembers what it was", async () => {
    const tx = batchTx([{ id: IDS[0], surveyId: survey.id, outcome: "lowQuality" }]);
    mockResponseFindMany.mockResolvedValueOnce([readbackRow({ id: IDS[0] })]);

    const result = await setScopedResponsesOutcome(IDS, null, { workspaceId: WORKSPACE_ID });

    expect(tx.response.updateMany.mock.calls[0][0].data).toEqual({ outcome: null });
    expect(result.changes).toEqual([{ id: IDS[0], surveyId: survey.id, previous: "lowQuality" }]);
  });

  test("nothing in scope, or nothing to change, writes and reads back nothing", async () => {
    const tx = batchTx([{ id: IDS[0], surveyId: survey.id, outcome: "lowQuality" }]);

    const result = await setScopedResponsesOutcome(IDS, "lowQuality", { workspaceId: WORKSPACE_ID });

    expect(tx.response.updateMany).not.toHaveBeenCalled();
    expect(mockResponseFindMany).not.toHaveBeenCalled();
    expect(result).toEqual({ matched: 1, changes: [], rows: [] });
  });
  describe("the Feedback Record cleanup (ENG-6785)", () => {
    test("is queued in the same transaction, for the changed responses only, and drained after commit", async () => {
      const tx = batchTx([
        { id: IDS[0], surveyId: survey.id, outcome: null },
        { id: IDS[1], surveyId: survey.id, outcome: "lowQuality" },
      ]);
      mockResponseFindMany.mockResolvedValueOnce([readbackRow({ id: IDS[0] })]);
      mockEnqueueOutcomeCleanups.mockResolvedValueOnce({ drainNowIds: ["cln-1"] });

      await setScopedResponsesOutcome(IDS, "lowQuality", { workspaceId: WORKSPACE_ID });

      expect(mockEnqueueOutcomeCleanups).toHaveBeenCalledTimes(1);
      expect(mockEnqueueOutcomeCleanups).toHaveBeenCalledWith(tx, {
        organizationId: "clorg",
        workspaceId: WORKSPACE_ID,
        changes: [{ id: IDS[0], surveyId: survey.id }],
      });
      expect(tx.response.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
        mockEnqueueOutcomeCleanups.mock.invocationCallOrder[0]
      );
      // After the transaction callback returned, i.e. after the commit.
      expect(mockDrainCleanups).toHaveBeenCalledWith({ ids: ["cln-1"] });
      expect(mockDrainCleanups.mock.invocationCallOrder[0]).toBeGreaterThan(
        mockTransaction.mock.invocationCallOrder[0]
      );
    });

    test("a restore queues it the same way", async () => {
      batchTx([{ id: IDS[0], surveyId: survey.id, outcome: "lowQuality" }]);
      mockResponseFindMany.mockResolvedValueOnce([readbackRow({ id: IDS[0] })]);

      await setScopedResponsesOutcome(IDS, null, { workspaceId: WORKSPACE_ID });

      expect(mockEnqueueOutcomeCleanups).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ changes: [{ id: IDS[0], surveyId: survey.id }] })
      );
    });

    test("nothing to change queues and drains nothing", async () => {
      batchTx([{ id: IDS[0], surveyId: survey.id, outcome: "lowQuality" }]);

      await setScopedResponsesOutcome(IDS, "lowQuality", { workspaceId: WORKSPACE_ID });

      expect(mockEnqueueOutcomeCleanups).not.toHaveBeenCalled();
      expect(mockDrainCleanups).not.toHaveBeenCalled();
    });

    test("a Hub outage only delays the cleanup: a drain that throws never fails the marking", async () => {
      batchTx([{ id: IDS[0], surveyId: survey.id, outcome: null }]);
      mockResponseFindMany.mockResolvedValueOnce([readbackRow({ id: IDS[0] })]);
      mockEnqueueOutcomeCleanups.mockResolvedValueOnce({ drainNowIds: ["cln-1"] });
      mockDrainCleanups.mockRejectedValueOnce(new Error("hub down"));

      const result = await setScopedResponsesOutcome(IDS, "lowQuality", { workspaceId: WORKSPACE_ID });

      expect(result.changes).toHaveLength(1);
      expect(mockLoggerError).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceId: WORKSPACE_ID }),
        expect.stringContaining("drain job")
      );
    });

    test("a transaction that rolls back queues nothing to drain", async () => {
      mockTransaction.mockRejectedValueOnce(new Error("rolled back"));

      await expect(
        setScopedResponsesOutcome(IDS, "lowQuality", { workspaceId: WORKSPACE_ID })
      ).rejects.toThrow("rolled back");

      expect(mockDrainCleanups).not.toHaveBeenCalled();
    });
  });
});

describe("updateScopedResponse — the Feedback Record cleanup on an outcome change (ENG-6785)", () => {
  const patchOutcome = (outcome: "lowQuality" | null) =>
    updateScopedResponse({
      responseId: "clrs1",
      workspaceId: survey.workspaceId,
      survey,
      patch: { outcome },
    });
  const outcomeTx = (previous: "lowQuality" | null) => {
    const tx = txStub({
      workspace: { findUniqueOrThrow: vi.fn().mockResolvedValue({ organizationId: "clorg" }) },
    });
    tx.response.findFirst.mockResolvedValue({ outcome: previous });
    return runTx(tx);
  };

  test.each([
    ["marking", null, "lowQuality"],
    ["restoring", "lowQuality", null],
  ] as const)("%s queues it in the transaction and drains it after commit", async (_name, previous, next) => {
    const tx = outcomeTx(previous);
    mockEnqueueOutcomeCleanups.mockResolvedValueOnce({ drainNowIds: ["cln-1"] });

    await patchOutcome(next);

    expect(tx.response.findFirst.mock.calls[0][0].where).toEqual({
      id: "clrs1",
      survey: { workspaceId: survey.workspaceId },
    });
    expect(mockEnqueueOutcomeCleanups).toHaveBeenCalledWith(tx, {
      organizationId: "clorg",
      workspaceId: survey.workspaceId,
      changes: [{ id: "clrs1", surveyId: survey.id }],
    });
    expect(mockDrainCleanups).toHaveBeenCalledWith({ ids: ["cln-1"] });
  });

  test("an outcome the response already has queues nothing", async () => {
    outcomeTx("lowQuality");

    await patchOutcome("lowQuality");

    expect(mockEnqueueOutcomeCleanups).not.toHaveBeenCalled();
    expect(mockDrainCleanups).not.toHaveBeenCalled();
  });

  test("a patch that does not carry the outcome neither reads nor queues anything", async () => {
    const tx = runTx(txStub());

    await updateScopedResponse({
      responseId: "clrs1",
      workspaceId: survey.workspaceId,
      survey,
      patch: { finished: true },
    });

    expect(tx.response.findFirst).not.toHaveBeenCalled();
    expect(mockEnqueueOutcomeCleanups).not.toHaveBeenCalled();
  });

  test("a drain that throws never fails the patch", async () => {
    outcomeTx(null);
    mockEnqueueOutcomeCleanups.mockResolvedValueOnce({ drainNowIds: ["cln-1"] });
    mockDrainCleanups.mockRejectedValueOnce(new Error("hub down"));

    await expect(patchOutcome("lowQuality")).resolves.toEqual({ ok: true, responseId: "clrs1" });
  });

  // Against the real Hub: a Hub that accepts the connection and never answers held the request for the
  // SDK's 60 s attempt timeout, although the outcome was long committed.
  test("a Hub that never answers does not hold the patch past the inline drain's wait", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      outcomeTx(null);
      mockEnqueueOutcomeCleanups.mockResolvedValueOnce({ drainNowIds: ["cln-1"] });
      mockDrainCleanups.mockReturnValueOnce(new Promise(() => {}));

      const settled = vi.fn();
      const pending = patchOutcome("lowQuality").then(settled);
      await vi.advanceTimersByTimeAsync(INLINE_DRAIN_WAIT_MS);
      await pending;

      expect(settled).toHaveBeenCalledWith({ ok: true, responseId: "clrs1" });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("updateScopedResponse — the Feedback Records of a corrected response", () => {
  type TPatch = Parameters<typeof updateScopedResponse>[0]["patch"];

  const patchResponse = async (
    patch: TPatch,
    {
      after = {},
      stored = null,
      tx = {},
    }: { after?: Record<string, unknown>; stored?: unknown; tx?: Record<string, unknown> } = {}
  ) => {
    // A finished response also completes its survey invite, with a raw statement.
    const client = txStub({ $executeRaw: vi.fn(), ...tx });
    client.response.findFirst.mockResolvedValue(stored);
    client.response.update.mockResolvedValue({
      id: "clrs1",
      finished: true,
      outcome: null,
      data: {},
      variables: {},
      language: null,
      ...after,
    });
    mockEnqueueOutcomeCleanups.mockResolvedValue({ drainNowIds: ["cln-1"] });
    runTx(client);
    await updateScopedResponse({ responseId: "clrs1", workspaceId: survey.workspaceId, survey, patch });
    return client;
  };

  test.each<[string, TPatch]>([
    ["corrects answers", { data: { q1: "fixed" } }],
    ["corrects Embedded Data", { variables: { score: 3 } }],
    ["corrects the language", { language: "de" }],
    ["corrects the ending", { endingId: null }],
    ["finishes a response that may have been corrected while reopened", { finished: true }],
  ])("queues the cleanup and drains it for a patch that %s", async (_name, patch) => {
    const tx = await patchResponse(patch);

    expect(mockEnqueueOutcomeCleanups).toHaveBeenCalledTimes(1);
    expect(mockEnqueueOutcomeCleanups).toHaveBeenCalledWith(tx, {
      organizationId: "clorg",
      workspaceId: survey.workspaceId,
      changes: [{ id: "clrs1", surveyId: survey.id }],
    });
    expect(mockDrainCleanups).toHaveBeenCalledWith({ ids: ["cln-1"] });
  });

  test("queues the cleanup when the patch leaves a reopened response to a quota that ends the survey", async () => {
    mockEvaluateQuotas.mockResolvedValueOnce({ shouldEndSurvey: true });

    await patchResponse({ data: { q1: "fixed" } }, { after: { finished: false } });

    expect(mockEnqueueOutcomeCleanups).toHaveBeenCalledTimes(1);
  });

  test.each<[string, TPatch, Parameters<typeof patchResponse>[1]]>([
    ["leaves the response unfinished", { data: {} }, { after: { finished: false } }],
    ["touches a Low quality response", { data: {} }, { after: { outcome: "lowQuality" } }],
    ["changes only tags, which no record carries", { tagIds: [] }, {}],
    [
      "corrects a response of a survey no feedback source maps",
      { data: {} },
      { tx: { feedbackSourceFormbricksMapping: { findFirst: () => Promise.resolve(null) } } },
    ],
  ])("queues nothing for a patch that %s", async (_name, patch, state) => {
    await patchResponse(patch, state);

    expect(mockEnqueueOutcomeCleanups).not.toHaveBeenCalled();
    expect(mockDrainCleanups).not.toHaveBeenCalled();
  });

  describe("the choice ids stored beside the answers", () => {
    const stored = {
      data: { single: "Surveys", multi: ["A", "B"], gone: "X" },
      calBookings: null,
      meta: { source: "link", choiceIds: { single: ["id-s"], multi: ["id-a", "id-b"], gone: ["id-x"] } },
    };
    const writtenMeta = async (data: TPatch["data"], row: unknown = stored): Promise<unknown> => {
      const tx = await patchResponse({ data }, { stored: row });
      const [{ data: written }] = tx.response.update.mock.calls[0] as [{ data: { meta?: unknown } }];
      return written.meta;
    };

    test("a changed or removed answer loses its ids, an unchanged one and the rest of meta stay", async () => {
      await expect(writtenMeta({ single: "Analytics", multi: ["A", "B"] })).resolves.toEqual({
        source: "link",
        choiceIds: { multi: ["id-a", "id-b"] },
      });
    });

    test("one swapped option loses the ids of its whole answer", async () => {
      await expect(writtenMeta({ ...stored.data, multi: ["A", "C"] })).resolves.toMatchObject({
        choiceIds: { single: ["id-s"], gone: ["id-x"] },
      });
    });

    test.each([
      ["repeats every answer", stored.data, stored],
      ["corrects a response without ids", { single: "Analytics" }, { ...stored, meta: { source: "link" } }],
    ])("meta is not written when the patch %s", async (_name, data, row) => {
      await expect(writtenMeta(data, row)).resolves.toBeUndefined();
    });
  });
});
