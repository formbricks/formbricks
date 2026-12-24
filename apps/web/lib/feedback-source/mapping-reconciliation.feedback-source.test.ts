import { OTHER_SURVEY_ID, SURVEY_ID, buildBlocks, scheduled } from "./__mocks__/mapping-reconciliation-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import {
  applyReconciliationToFeedbackSource,
  reconcileFeedbackSourcesForSurvey,
  scheduleFeedbackSourceReconciliation,
} from "./mapping-reconciliation";
import { getFeedbackSourcesToReconcile } from "./service";

// Deliberately unmocked: @/lib/survey/utils, @formbricks/types/feedback-source and
// @/lib/utils/validate. The point of these tests is that the real element walk, the real
// element-type -> Hub-field table and the real id validation decide the outcome; stubbing any of
// them would let the fixtures drift from what production sees.

const SOURCE_ID = "clxxxxxxxxxxxxxxxx001";
const WORKSPACE_ID = "clxxxxxxxxxxxxxxxx002";

const mockTx = () => {
  const tx = {
    feedbackSource: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    feedbackSourceFormbricksMapping: {
      count: vi.fn().mockResolvedValue(1),
      createMany: vi.fn(),
      deleteMany: vi.fn<(args: { where: { elementId?: { in: string[] } } }) => Promise<{ count: number }>>(),
      updateMany: vi.fn(),
    },
  };
  vi.mocked(prisma.$transaction).mockImplementation(async (fn) => fn(tx as never));
  return tx;
};

describe("applyReconciliationToFeedbackSource", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("does not open a transaction for an empty delta", async () => {
    await applyReconciliationToFeedbackSource(SOURCE_ID, WORKSPACE_ID, SURVEY_ID, {
      toCreate: [],
      toDelete: [],
      toUpdate: [],
    });

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  // Regression: without surveyId in the where clause this deleted the matching elementIds across
  // every survey the source maps.
  test("scopes the delete to the reconciled survey", async () => {
    const tx = mockTx();

    await applyReconciliationToFeedbackSource(SOURCE_ID, WORKSPACE_ID, SURVEY_ID, {
      toCreate: [],
      toDelete: ["el-1", "el-2"],
      toUpdate: [],
    });

    expect(tx.feedbackSourceFormbricksMapping.deleteMany).toHaveBeenCalledWith({
      where: {
        feedbackSourceId: SOURCE_ID,
        workspaceId: WORKSPACE_ID,
        surveyId: SURVEY_ID,
        elementId: { in: ["el-1", "el-2"] },
      },
    });
  });

  test("batches updates by hubFieldType and scopes them to the survey", async () => {
    const tx = mockTx();

    await applyReconciliationToFeedbackSource(SOURCE_ID, WORKSPACE_ID, SURVEY_ID, {
      toCreate: [],
      toDelete: [],
      toUpdate: [
        { elementId: "el-a", hubFieldType: "nps" },
        { elementId: "el-b", hubFieldType: "categorical" },
        { elementId: "el-c", hubFieldType: "nps" },
      ],
    });

    // Three changed elements, two distinct target types -> two statements, not three.
    expect(tx.feedbackSourceFormbricksMapping.updateMany).toHaveBeenCalledTimes(2);
    expect(tx.feedbackSourceFormbricksMapping.updateMany).toHaveBeenCalledWith({
      where: {
        feedbackSourceId: SOURCE_ID,
        workspaceId: WORKSPACE_ID,
        surveyId: SURVEY_ID,
        elementId: { in: ["el-a", "el-c"] },
      },
      data: { hubFieldType: "nps" },
    });
    expect(tx.feedbackSourceFormbricksMapping.updateMany).toHaveBeenCalledWith({
      where: {
        feedbackSourceId: SOURCE_ID,
        workspaceId: WORKSPACE_ID,
        surveyId: SURVEY_ID,
        elementId: { in: ["el-b"] },
      },
      data: { hubFieldType: "categorical" },
    });
  });

  test("creates new mappings for the reconciled survey, tolerating a concurrent writer", async () => {
    const tx = mockTx();

    await applyReconciliationToFeedbackSource(SOURCE_ID, WORKSPACE_ID, SURVEY_ID, {
      toCreate: [{ elementId: "el-new", hubFieldType: "rating" }],
      toDelete: [],
      toUpdate: [],
    });

    expect(tx.feedbackSourceFormbricksMapping.createMany).toHaveBeenCalledWith({
      data: [
        {
          feedbackSourceId: SOURCE_ID,
          workspaceId: WORKSPACE_ID,
          surveyId: SURVEY_ID,
          elementId: "el-new",
          hubFieldType: "rating",
        },
      ],
      skipDuplicates: true,
    });
  });

  test("applies delete, update and create in a single transaction", async () => {
    const tx = mockTx();

    await applyReconciliationToFeedbackSource(SOURCE_ID, WORKSPACE_ID, SURVEY_ID, {
      toCreate: [{ elementId: "el-new", hubFieldType: "rating" }],
      toDelete: ["el-gone"],
      toUpdate: [{ elementId: "el-retyped", hubFieldType: "nps" }],
    });

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.feedbackSourceFormbricksMapping.deleteMany).toHaveBeenCalledTimes(1);
    expect(tx.feedbackSourceFormbricksMapping.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.feedbackSourceFormbricksMapping.createMany).toHaveBeenCalledTimes(1);
  });

  test("rejects a malformed id without writing, and still does not throw", async () => {
    const tx = mockTx();

    await expect(
      applyReconciliationToFeedbackSource(SOURCE_ID, WORKSPACE_ID, "not-a-cuid", {
        toCreate: [],
        toDelete: ["el-1"],
        toUpdate: [],
      })
    ).resolves.toBeUndefined();

    expect(tx.feedbackSourceFormbricksMapping.deleteMany).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalled();
  });

  // A source with no rows left publishes nothing and can never be found by reconciliation again, so
  // it would sit in the table looking healthy. `error` is already rendered as a badge and also takes
  // the source out of the publish path until someone re-maps it.
  test("flags the source as errored when the delete leaves it with no mappings at all", async () => {
    const tx = mockTx();
    tx.feedbackSourceFormbricksMapping.count.mockResolvedValue(0);

    await applyReconciliationToFeedbackSource(SOURCE_ID, WORKSPACE_ID, SURVEY_ID, {
      toCreate: [],
      toDelete: ["el-last"],
      toUpdate: [],
    });

    // Scoped to `active`: the write used to be unconditional and also overwrote `paused`, and the
    // resume toggle would then flip that source to `active` — silently resuming something an
    // operator had deliberately disabled.
    expect(tx.feedbackSource.updateMany).toHaveBeenCalledWith({
      where: { id: SOURCE_ID, workspaceId: WORKSPACE_ID, status: "active" },
      data: { status: "error" },
    });
    expect(logger.error).toHaveBeenCalled();
  });

  test("does not flag, or log, a source that was already paused", async () => {
    const tx = mockTx();
    tx.feedbackSourceFormbricksMapping.count.mockResolvedValue(0);
    // No row matched the `active` filter — the source is paused.
    tx.feedbackSource.updateMany.mockResolvedValue({ count: 0 });

    await applyReconciliationToFeedbackSource(SOURCE_ID, WORKSPACE_ID, SURVEY_ID, {
      toCreate: [],
      toDelete: ["el-last"],
      toUpdate: [],
    });

    // The log has to follow the write: claiming "flagged as errored" when nothing changed would send
    // an operator looking for a state the source is not in.
    expect(logger.error).not.toHaveBeenCalled();
  });

  // Counted across every survey, so a source still serving a sibling survey keeps working.
  test("leaves the source alone when mappings for another survey survive", async () => {
    const tx = mockTx();
    tx.feedbackSourceFormbricksMapping.count.mockResolvedValue(2);

    await applyReconciliationToFeedbackSource(SOURCE_ID, WORKSPACE_ID, SURVEY_ID, {
      toCreate: [],
      toDelete: ["el-last"],
      toUpdate: [],
    });

    // The flag is written with updateMany; `update` is never called here, so asserting on it would hold
    // even with the `remainingMappings === 0` guard deleted.
    expect(tx.feedbackSource.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "error" } })
    );
  });

  // The count must run after the creates, or a source about to regain rows gets flagged.
  test("does not flag the source when a create replaces everything deleted", async () => {
    const tx = mockTx();
    tx.feedbackSourceFormbricksMapping.count.mockResolvedValue(1);

    await applyReconciliationToFeedbackSource(SOURCE_ID, WORKSPACE_ID, SURVEY_ID, {
      toCreate: [{ elementId: "el-new", hubFieldType: "rating" }],
      toDelete: ["el-old"],
      toUpdate: [],
    });

    const countOrder = tx.feedbackSourceFormbricksMapping.count.mock.invocationCallOrder[0];
    const createOrder = tx.feedbackSourceFormbricksMapping.createMany.mock.invocationCallOrder[0];
    expect(countOrder).toBeGreaterThan(createOrder);
    expect(tx.feedbackSource.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "error" } })
    );
  });

  // A previous run flags `error` when it strips the last mapping. Reconciliation is also what repairs
  // that — retype the question back and an `all`-scoped run re-creates the row — so it has to clear the
  // flag too, or the source stays badged and filtered out of the publish path despite being correct.
  test("clears an error flag once it has given the source something to publish again", async () => {
    const tx = mockTx();

    await applyReconciliationToFeedbackSource(SOURCE_ID, WORKSPACE_ID, SURVEY_ID, {
      toCreate: [{ elementId: "el-recreated", hubFieldType: "rating" }],
      toDelete: [],
      toUpdate: [],
    });

    // The `status: "error"` in the where is load-bearing beyond the happy path: it is what stops a
    // survey edit silently resuming a source an operator had deliberately paused.
    expect(tx.feedbackSource.updateMany).toHaveBeenCalledWith({
      where: { id: SOURCE_ID, workspaceId: WORKSPACE_ID, status: "error" },
      data: { status: "active" },
    });
  });

  test("does not clear the error flag when nothing is being created", async () => {
    const tx = mockTx();
    tx.feedbackSourceFormbricksMapping.count.mockResolvedValue(2);

    await applyReconciliationToFeedbackSource(SOURCE_ID, WORKSPACE_ID, SURVEY_ID, {
      toCreate: [],
      toDelete: [],
      toUpdate: [{ elementId: "el-retyped", hubFieldType: "nps" }],
    });

    expect(tx.feedbackSource.updateMany).not.toHaveBeenCalled();
  });

  test("logs and swallows a database failure so the survey write is never blocked", async () => {
    vi.mocked(prisma.$transaction).mockRejectedValue(new Error("DB failure"));

    await expect(
      applyReconciliationToFeedbackSource(SOURCE_ID, WORKSPACE_ID, SURVEY_ID, {
        toCreate: [],
        toDelete: ["el-1"],
        toUpdate: [],
      })
    ).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ feedbackSourceId: SOURCE_ID, surveyId: SURVEY_ID }),
      "Failed to apply feedback-source reconciliation"
    );
  });
});

describe("reconcileFeedbackSourcesForSurvey", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("reconciles each active source against the persisted blocks", async () => {
    const tx = mockTx();
    vi.mocked(getFeedbackSourcesToReconcile).mockResolvedValue([
      {
        id: SOURCE_ID,
        workspaceId: WORKSPACE_ID,
        elementScope: "specific",
        formbricksMappings: [
          { surveyId: SURVEY_ID, elementId: "el-kept", hubFieldType: "rating" },
          { surveyId: SURVEY_ID, elementId: "el-gone", hubFieldType: "text" },
          { surveyId: OTHER_SURVEY_ID, elementId: "el-sibling", hubFieldType: "nps" },
        ],
      },
    ] as Awaited<ReturnType<typeof getFeedbackSourcesToReconcile>>);

    await reconcileFeedbackSourcesForSurvey(SURVEY_ID, buildBlocks([{ id: "el-kept", type: "rating" }]));

    expect(getFeedbackSourcesToReconcile).toHaveBeenCalledWith(SURVEY_ID);
    // The sibling survey's row must survive; only this survey's stale row is removed.
    expect(tx.feedbackSourceFormbricksMapping.deleteMany).toHaveBeenCalledWith({
      where: {
        feedbackSourceId: SOURCE_ID,
        workspaceId: WORKSPACE_ID,
        surveyId: SURVEY_ID,
        elementId: { in: ["el-gone"] },
      },
    });
  });

  test("does nothing when the survey backs no feedback source", async () => {
    vi.mocked(getFeedbackSourcesToReconcile).mockResolvedValue([]);

    await reconcileFeedbackSourcesForSurvey(SURVEY_ID, buildBlocks([{ id: "el-a", type: "openText" }]));

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("logs and swallows a lookup failure so the survey write is never blocked", async () => {
    vi.mocked(getFeedbackSourcesToReconcile).mockRejectedValue(new Error("DB down"));

    await expect(
      reconcileFeedbackSourcesForSurvey(SURVEY_ID, buildBlocks([{ id: "el-a", type: "openText" }]))
    ).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ surveyId: SURVEY_ID }),
      "Failed to reconcile feedback sources after survey update"
    );
  });
});

/**
 * The interleaving `after()` makes possible.
 *
 * Deferring the work off the request path means two saves can have their callbacks run in either
 * order, and the editor autosaves every 10 seconds — so this is routine, not exotic. Reconciling
 * against the blocks each request captured would let the older callback undo the newer save. The
 * deferred task therefore re-reads the survey, and these tests fire the callbacks in reverse order
 * to prove it.
 */
describe("scheduleFeedbackSourceReconciliation", () => {
  const OLD_BLOCKS = [
    { id: "b1", elements: [{ id: "el-old", type: "openText" }] },
  ] as unknown as TSurveyBlock[];
  const NEW_BLOCKS = [
    {
      id: "b1",
      elements: [
        { id: "el-old", type: "openText" },
        { id: "el-new", type: "openText" },
      ],
    },
  ] as unknown as TSurveyBlock[];

  beforeEach(() => {
    scheduled.length = 0;
    vi.mocked(getFeedbackSourcesToReconcile).mockResolvedValue([]);
  });

  test("a stale callback does not delete the mapping a newer save created", async () => {
    const tx = mockTx();
    // The source is mapped to both questions, which is the state after the *newer* save.
    vi.mocked(getFeedbackSourcesToReconcile).mockResolvedValue([
      {
        id: SOURCE_ID,
        workspaceId: WORKSPACE_ID,
        elementScope: "specific",
        formbricksMappings: [
          { surveyId: SURVEY_ID, elementId: "el-old", hubFieldType: "text" },
          { surveyId: SURVEY_ID, elementId: "el-new", hubFieldType: "text" },
        ],
      },
    ] as never);

    // Two saves. The second added `el-new`, and it is what is actually stored.
    await scheduleFeedbackSourceReconciliation(SURVEY_ID, WORKSPACE_ID, OLD_BLOCKS);
    await scheduleFeedbackSourceReconciliation(SURVEY_ID, WORKSPACE_ID, NEW_BLOCKS);
    expect(scheduled).toHaveLength(2);

    vi.mocked(prisma.survey.findUnique).mockResolvedValue({ blocks: NEW_BLOCKS } as never);

    // Reverse order on purpose: the older request's callback runs last. Against the blocks it
    // captured, `el-new` is absent from the survey and would be classified as removed — deleting
    // the mapping the newer save had just created.
    await scheduled[1]();
    await scheduled[0]();

    const deleted = vi
      .mocked(tx.feedbackSourceFormbricksMapping.deleteMany)
      .mock.calls.flatMap((call) => call[0]?.where?.elementId?.in ?? []);
    expect(deleted).not.toContain("el-new");
    expect(deleted).toEqual([]);
  });

  // The deferred read happens outside the request that authorized the save, so the tenant constraint
  // has to be in the query rather than inherited from the caller. Scoped via the composite
  // @@unique([id, workspaceId]) on Survey.
  test("scopes the deferred survey re-read to the workspace, not the id alone", async () => {
    await scheduleFeedbackSourceReconciliation(SURVEY_ID, WORKSPACE_ID, OLD_BLOCKS);
    vi.mocked(prisma.survey.findUnique).mockResolvedValue({ blocks: OLD_BLOCKS } as never);

    await scheduled[0]();

    expect(prisma.survey.findUnique).toHaveBeenCalledWith({
      where: { id: SURVEY_ID, workspaceId: WORKSPACE_ID },
      select: { blocks: true },
    });
  });

  test("skips a survey deleted between the save and the callback", async () => {
    await scheduleFeedbackSourceReconciliation(SURVEY_ID, WORKSPACE_ID, OLD_BLOCKS);
    vi.mocked(prisma.survey.findUnique).mockResolvedValue(null);

    await scheduled[0]();

    // Diffing against nothing would read as "this survey has no questions" and delete every mapping.
    expect(getFeedbackSourcesToReconcile).not.toHaveBeenCalled();
  });

  test("a failing read is logged rather than lost, since Next swallows after() throws", async () => {
    await scheduleFeedbackSourceReconciliation(SURVEY_ID, WORKSPACE_ID, OLD_BLOCKS);
    vi.mocked(prisma.survey.findUnique).mockRejectedValue(new Error("connection reset"));

    await expect(scheduled[0]()).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalled();
  });
});
