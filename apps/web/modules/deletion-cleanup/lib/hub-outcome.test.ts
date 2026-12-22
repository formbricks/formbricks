import {
  SURVEY,
  TENANT,
  type TRow,
  createFeedbackRecordsBatch,
  createdRecords,
  dbRow,
  deleteFeedbackRecord,
  getFeedbackSourcesBySurveyId,
  getSurvey,
  hubCalls,
  hubError,
  hubOk,
  hubRecord,
  listFeedbackRecords,
  outcomeRow,
  resultOf,
  run,
  source,
  survey,
  updateFeedbackRecord,
} from "./__mocks__/hub-outcome-setup";
import { prisma } from "@/lib/__mocks__/database";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CLEANUP_SETTLE_MS } from "./constants";

const { logger } = await import("@formbricks/logger");

let responses: Map<string, TRow>;

const addResponse = (id: string, overrides: Partial<TRow> = {}): TRow => {
  const row: TRow = {
    id,
    outcome: null,
    finished: true,
    surveyId: SURVEY,
    data: { "el-text": `answer of ${id}`, "el-nps": 9 },
    ...overrides,
  };
  responses.set(id, row);
  return row;
};

/** The next listings the Hub answers with, one page per call; an empty page once they run out. */
let listPages: unknown[];
const listsNext = (...pages: unknown[][]) => listPages.push(...pages);

const setOutcome = (id: string, outcome: TRow["outcome"]) => {
  (responses.get(id) as TRow).outcome = outcome;
};

describe("reconcileResponseOutcomes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    responses = new Map();
    listPages = [];

    vi.mocked(listFeedbackRecords).mockImplementation(() =>
      Promise.resolve(hubOk({ data: listPages.shift() ?? [] }))
    );
    vi.mocked(deleteFeedbackRecord).mockResolvedValue(hubOk({ deleted: true }));
    vi.mocked(updateFeedbackRecord).mockResolvedValue(hubOk({ id: "existing" }));
    vi.mocked(createFeedbackRecordsBatch).mockImplementation((inputs: unknown[]) =>
      Promise.resolve({
        results: inputs.map(() => hubOk({ id: "created" })),
      })
    );
    vi.mocked(getSurvey).mockResolvedValue(survey() as never);
    vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([source()] as never);
    vi.mocked(prisma.response.findMany).mockImplementation(((args: { where: { id: { in: string[] } } }) =>
      Promise.resolve(
        args.where.id.in.flatMap((id) => (responses.has(id) ? [dbRow(responses.get(id) as TRow)] : []))
      )) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("marking Low quality", () => {
    test("lists only that response's records of the survey, deletes them until a listing is empty, and looks again after the settle time", async () => {
      addResponse("r1", { outcome: "lowQuality" });
      listsNext([hubRecord("h1", "r1"), hubRecord("h2", "r1", "el-nps")]);

      const results = await run(outcomeRow("r1"));

      expect(hubCalls()).toEqual(["list", "delete:h1", "delete:h2", "list"]);
      expect(vi.mocked(listFeedbackRecords).mock.calls[0]?.[0]).toEqual({
        tenant_id: TENANT,
        source_type: ["formbricks_survey"],
        source_id: [SURVEY],
        submission_id: ["r1"],
        limit: 100,
      });
      expect(createdRecords()).toHaveLength(0);
      expect(resultOf(results, outcomeRow("r1"))).toEqual({ status: "again", delayMs: CLEANUP_SETTLE_MS });
    });

    test("a listing that finds nothing is done, and deletes nothing", async () => {
      addResponse("r1", { outcome: "lowQuality" });

      const results = await run(outcomeRow("r1"));

      expect(hubCalls()).toEqual(["list"]);
      expect(resultOf(results, outcomeRow("r1"))).toEqual({ status: "done" });
    });

    test("a record the Hub no longer has (404 on delete) counts as already gone, not as a failure", async () => {
      addResponse("r1", { outcome: "lowQuality" });
      listsNext([hubRecord("h1", "r1")]);
      vi.mocked(deleteFeedbackRecord).mockResolvedValue(hubError(404));

      const results = await run(outcomeRow("r1"));

      expect(resultOf(results, outcomeRow("r1"))).toEqual({ status: "again", delayMs: CLEANUP_SETTLE_MS });
    });

    test("a delete the Hub refuses is a failure to retry", async () => {
      addResponse("r1", { outcome: "lowQuality" });
      listsNext([hubRecord("h1", "r1")]);
      vi.mocked(deleteFeedbackRecord).mockResolvedValue(hubError(500));

      const results = await run(outcomeRow("r1"));

      expect(resultOf(results, outcomeRow("r1"))).toEqual({ status: "failed", error: "hubDelete:500" });
    });

    test("a response deleted in the meantime is left to its own deletion cleanup", async () => {
      const results = await run(outcomeRow("gone"));

      expect(resultOf(results, outcomeRow("gone"))).toEqual({ status: "done" });
      expect(hubCalls()).toEqual([]);
    });
  });

  describe("restoring", () => {
    test("creates the records of every mapped element, and the same ones as the first time", async () => {
      addResponse("r1");
      const first = await run(outcomeRow("r1"));
      const published = createdRecords();
      expect(published).toHaveLength(2);
      expect(published).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            tenant_id: TENANT,
            source_type: "formbricks_survey",
            source_id: SURVEY,
            submission_id: "r1",
            field_id: "el-text",
            value_text: "answer of r1",
          }),
          expect.objectContaining({ submission_id: "r1", field_id: "el-nps", value_number: 9 }),
        ])
      );

      // Marked, then restored: the records come back with the values they had.
      setOutcome("r1", "lowQuality");
      listsNext([hubRecord("h1", "r1"), hubRecord("h2", "r1", "el-nps")]);
      await run(outcomeRow("r1"));
      vi.mocked(createFeedbackRecordsBatch).mockClear();
      setOutcome("r1", null);
      const restored = await run(outcomeRow("r1"));

      expect(createdRecords()).toEqual(published);
      expect(first).toEqual(restored);
      expect(resultOf(restored, outcomeRow("r1"))).toEqual({ status: "done" });
    });

    test("a record that is still there (a cleanup that had not run) is corrected in place, in order: create, look up, update", async () => {
      addResponse("r1");
      vi.mocked(createFeedbackRecordsBatch).mockImplementation((inputs: unknown[]) =>
        Promise.resolve({
          results: inputs.map(() => hubError(409, "conflict")),
        })
      );
      vi.mocked(listFeedbackRecords).mockResolvedValue(hubOk({ data: [{ id: "existing" }] }));

      const results = await run(outcomeRow("r1"));

      expect(hubCalls()).toEqual(["create:2", "list", "list", "update:existing", "update:existing"]);
      expect(vi.mocked(listFeedbackRecords).mock.calls.map(([params]) => params)).toEqual([
        { tenant_id: TENANT, submission_id: ["r1"], field_id: ["el-text"], limit: 1 },
        { tenant_id: TENANT, submission_id: ["r1"], field_id: ["el-nps"], limit: 1 },
      ]);
      expect(resultOf(results, outcomeRow("r1"))).toEqual({ status: "done" });
    });

    test("a create refused with tenant_write_conflict (a purge is running) is a retryable failure, not a duplicate and not an error", async () => {
      addResponse("r1");
      vi.mocked(createFeedbackRecordsBatch).mockImplementation((inputs: unknown[]) =>
        Promise.resolve({
          results: inputs.map(() => hubError(409, "tenant_write_conflict")),
        })
      );

      const results = await run(outcomeRow("r1"));

      expect(resultOf(results, outcomeRow("r1"))).toEqual({ status: "failed", error: "hubReconcile:409" });
      // Nothing was looked up or patched as if the record existed.
      expect(hubCalls()).toEqual(["create:2"]);
      expect(logger.error).not.toHaveBeenCalled();
    });

    test.each([
      ["a response that is not finished", () => addResponse("r1", { finished: false })],
      [
        "a survey that is not workspace-visible",
        () => {
          addResponse("r1");
          vi.mocked(getSurvey).mockResolvedValue(survey({ visibility: "restricted" }) as never);
        },
      ],
      [
        "a survey with no active feedback source",
        () => {
          addResponse("r1");
          vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([]);
        },
      ],
    ])("publishes nothing for %s", async (_name, arrange) => {
      arrange();

      const results = await run(outcomeRow("r1"));

      expect(hubCalls()).toEqual([]);
      expect(resultOf(results, outcomeRow("r1"))).toEqual({ status: "done" });
    });
  });
});
