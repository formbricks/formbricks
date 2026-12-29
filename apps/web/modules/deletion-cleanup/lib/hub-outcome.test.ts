import {
  SURVEY,
  TENANT,
  type TRow,
  addResponse,
  budget,
  createFeedbackRecordsBatch,
  createdRecords,
  deleteFeedbackRecord,
  getFeedbackSourcesBySurveyId,
  getSurvey,
  hubCalls,
  hubError,
  hubOk,
  hubRecord,
  listFeedbackRecords,
  listPages,
  outcomeRow,
  resetHubOutcomeMocks,
  responses,
  resultOf,
  run,
  source,
  survey,
} from "./__mocks__/hub-outcome-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CLEANUP_SETTLE_MS } from "./constants";
import { reconcileResponseOutcomes } from "./hub-outcome";

const { logger } = await import("@formbricks/logger");

const listsNext = (...pages: unknown[][]) => listPages.push(...pages);

const setOutcome = (id: string, outcome: TRow["outcome"]) => {
  (responses.get(id) as TRow).outcome = outcome;
};

describe("reconcileResponseOutcomes", () => {
  beforeEach(resetHubOutcomeMocks);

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

    test("a record that is still there (a cleanup that had not run) is corrected in place, in order: list, create, look up, update", async () => {
      addResponse("r1");
      vi.mocked(createFeedbackRecordsBatch).mockImplementation((inputs: unknown[]) =>
        Promise.resolve({
          results: inputs.map(() => hubError(409, "conflict")),
        })
      );
      vi.mocked(listFeedbackRecords).mockImplementation(({ field_id: fieldIds }) =>
        Promise.resolve(hubOk({ data: [hubRecord("existing", "r1", fieldIds?.[0])] }))
      );

      const results = await run(outcomeRow("r1"));

      expect(hubCalls()).toEqual(["list", "create:2", "list", "list", "update:existing", "update:existing"]);
      expect(
        vi
          .mocked(listFeedbackRecords)
          .mock.calls.slice(1)
          .map(([params]) => params)
      ).toEqual([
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
      expect(hubCalls()).toEqual(["list", "create:2"]);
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

    test("deletes the record of an answer the response no longer has, and only that one", async () => {
      addResponse("r1", { data: { "el-text": "still here" } });
      listsNext([
        hubRecord("h1", "r1"),
        hubRecord("h2", "r1", "el-nps"),
        hubRecord("h3", "r1", "el-unmapped"),
      ]);

      const results = await run(outcomeRow("r1"));

      expect(hubCalls()).toEqual(["list", "delete:h2", "create:1"]);
      expect(resultOf(results, outcomeRow("r1"))).toEqual({ status: "done" });
    });

    test("reads every page of a response's records before it deletes any", async () => {
      addResponse("r1", { data: {} });
      vi.mocked(listFeedbackRecords).mockImplementation(({ cursor }) =>
        Promise.resolve(
          cursor
            ? hubOk({ data: [hubRecord("h2", "r1", "el-nps")] })
            : hubOk({ data: [hubRecord("h1", "r1")], next_cursor: "page-2" })
        )
      );

      await run(outcomeRow("r1"));

      expect(hubCalls()).toEqual(["list", "list", "delete:h1", "delete:h2"]);
    });

    test("a Hub that repeats its cursor does not hold the listing in a loop", async () => {
      addResponse("r1", { data: {} });
      vi.mocked(listFeedbackRecords)
        .mockResolvedValueOnce(hubOk({ data: [], next_cursor: "same" }))
        .mockResolvedValueOnce(hubOk({ data: [], next_cursor: "same" }));

      await run(outcomeRow("r1"));

      expect(listFeedbackRecords).toHaveBeenCalledTimes(2);
    });

    test("two sources of one directory do not delete each other's records", async () => {
      addResponse("r1");
      const [text, nps] = source().formbricksMappings;
      vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([
        source({ id: "source-1", formbricksMappings: [text] }),
        source({ id: "source-2", formbricksMappings: [nps] }),
      ] as never);
      listsNext([hubRecord("h1", "r1"), hubRecord("h2", "r1", "el-nps")]);

      await run(outcomeRow("r1"));

      expect(hubCalls()).toEqual(["list", "create:2"]);
    });

    test("a record the Hub refuses does not hold back another directory", async () => {
      addResponse("r1", { data: { "el-text": "still here" } });
      vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([
        source({ id: "source-1", feedbackDirectoryId: "dir-refusing" }),
        source({ id: "source-2" }),
      ] as never);
      vi.mocked(createFeedbackRecordsBatch).mockResolvedValueOnce({ results: [hubError(400)] });
      listsNext([], [hubRecord("h2", "r1", "el-nps")]);

      const results = await run(outcomeRow("r1"));

      expect(hubCalls()).toEqual(["list", "list", "delete:h2", "create:1", "create:1"]);
      expect(createdRecords().map((record) => record.tenant_id)).toEqual(["dir-refusing", TENANT]);
      expect(resultOf(results, outcomeRow("r1"))).toEqual({ status: "failed", error: "hubReconcile:400" });
    });

    // The next run starts over, so stopping within a response would stop every run at the same point.
    test("a run whose call budget is gone after the deletes still sends the current records", async () => {
      addResponse("r1", { data: { "el-text": "still here" } });
      listsNext([hubRecord("h2", "r1", "el-nps")]);

      const results = await reconcileResponseOutcomes([outcomeRow("r1")], budget(102));

      expect(hubCalls()).toEqual(["list", "delete:h2", "create:1"]);
      expect(resultOf(results, outcomeRow("r1"))).toEqual({ status: "done" });
    });

    test("a listing that takes the whole run is still followed by the deletes and the current records", async () => {
      addResponse("r1", { data: { "el-text": "still here" } });
      const spent = budget();
      vi.mocked(listFeedbackRecords).mockImplementationOnce(() => {
        spent.deadline = Date.now() - 1;
        return Promise.resolve(hubOk({ data: [hubRecord("h2", "r1", "el-nps")] }));
      });

      const results = await reconcileResponseOutcomes([outcomeRow("r1")], spent);

      expect(hubCalls()).toEqual(["list", "delete:h2", "create:1"]);
      expect(resultOf(results, outcomeRow("r1"))).toEqual({ status: "done" });
    });

    test("a failed listing does not keep the current records from being sent", async () => {
      addResponse("r1");
      vi.mocked(listFeedbackRecords).mockResolvedValueOnce(hubError(503));

      const results = await run(outcomeRow("r1"));

      expect(hubCalls()).toEqual(["list", "create:2"]);
      expect(resultOf(results, outcomeRow("r1"))).toEqual({ status: "failed", error: "hubList:503" });
    });

    test("a stale record the Hub refuses to delete is a failure to retry", async () => {
      addResponse("r1", { data: { "el-text": "still here" } });
      listsNext([hubRecord("h2", "r1", "el-nps")]);
      vi.mocked(deleteFeedbackRecord).mockResolvedValue(hubError(500));

      const results = await run(outcomeRow("r1"));

      expect(resultOf(results, outcomeRow("r1"))).toEqual({ status: "failed", error: "hubDelete:500" });
    });
  });
});
