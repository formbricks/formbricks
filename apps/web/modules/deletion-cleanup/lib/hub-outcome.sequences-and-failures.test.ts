import {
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
} from "./__mocks__/hub-outcome-setup";
import { prisma } from "@/lib/__mocks__/database";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { reconcileResponseOutcomes } from "./hub-outcome";

const listsNext = (...pages: unknown[][]) => listPages.push(...pages);

const setOutcome = (id: string, outcome: TRow["outcome"]) => {
  const row = responses.get(id) as TRow;
  row.outcome = outcome;
  row.updatedAt = new Date(row.updatedAt.getTime() + 1);
};

describe("reconcileResponseOutcomes", () => {
  beforeEach(resetHubOutcomeMocks);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("a quick sequence of changes", () => {
    test("mark, restore, mark: each run does what the outcome is at that moment, and the last one removes", async () => {
      addResponse("r1", { outcome: "lowQuality" });
      listsNext([hubRecord("h1", "r1")]);
      await run(outcomeRow("r1")); // the first mark's row
      expect(hubCalls()).toEqual(["list", "delete:h1", "list"]);
      vi.clearAllMocks();

      setOutcome("r1", null);
      await run(outcomeRow("r1")); // the restore's row (the mark's pending row was cancelled)
      expect(hubCalls()).toEqual(["list", "create:2"]);
      vi.clearAllMocks();

      setOutcome("r1", "lowQuality");
      listsNext([hubRecord("h3", "r1")]);
      await run(outcomeRow("r1")); // the second mark's row

      expect(hubCalls()).toEqual(["list", "delete:h3", "list"]);
    });

    test("a stale mark row run after a restore follows the CURRENT outcome: it rebuilds and deletes nothing", async () => {
      addResponse("r1"); // restored already; the mark's pending row is still there (or runs late)

      await run(outcomeRow("r1"));

      expect(hubCalls()).toEqual(["list", "create:2"]);
    });

    test("a restore that lands while the records are being deleted ends with them rebuilt", async () => {
      addResponse("r1", { outcome: "lowQuality" });
      listsNext([hubRecord("h1", "r1")]);
      // The first Hub delete is where the reviewer restores.
      vi.mocked(deleteFeedbackRecord).mockImplementationOnce(() => {
        setOutcome("r1", null);
        return Promise.resolve(hubOk({ deleted: true }));
      });

      const results = await run(outcomeRow("r1"));

      // Re-read after its Hub calls, the job saw the new outcome and rebuilt within the same run.
      expect(hubCalls()).toEqual(["list", "delete:h1", "list", "list", "create:2"]);
      expect(resultOf(results, outcomeRow("r1"))).toEqual({ status: "done" });
    });

    test("a mark that lands while the records are being rebuilt ends with them removed", async () => {
      addResponse("r1");
      vi.mocked(createFeedbackRecordsBatch).mockImplementationOnce((inputs: unknown[]) => {
        setOutcome("r1", "lowQuality");
        return Promise.resolve({ results: inputs.map(() => hubOk({ id: "created" })) });
      });
      const held = [hubRecord("h1", "r1"), hubRecord("h2", "r1", "el-nps")];
      listsNext(held, held);

      await run(outcomeRow("r1"));

      expect(hubCalls()).toEqual(["list", "create:2", "list", "delete:h1", "delete:h2", "list"]);
    });

    test("a correction that lands while older answers are being published ends with the corrected ones", async () => {
      const row = addResponse("r1");
      vi.mocked(createFeedbackRecordsBatch).mockImplementationOnce((inputs: unknown[]) => {
        row.data = { "el-text": "corrected", "el-nps": 9 };
        row.updatedAt = new Date(row.updatedAt.getTime() + 1);
        return Promise.resolve({ results: inputs.map(() => hubOk({ id: "created" })) });
      });

      const results = await run(outcomeRow("r1"));

      expect(createdRecords().at(-2)).toMatchObject({ field_id: "el-text", value_text: "corrected" });
      expect(resultOf(results, outcomeRow("r1"))).toEqual({ status: "done" });
    });

    // The correction's own drain may be done by then, and this run's row was cancelled by it: no retry comes.
    test("a run that fails after a correction landed publishes the corrected answers itself", async () => {
      const row = addResponse("r1");
      vi.mocked(createFeedbackRecordsBatch).mockImplementationOnce((inputs: unknown[]) => {
        row.data = { "el-text": "corrected", "el-nps": 9 };
        row.updatedAt = new Date(row.updatedAt.getTime() + 1);
        return Promise.resolve({ results: inputs.map((_, i) => (i ? hubError(503) : hubOk({ id: "c" }))) });
      });

      const results = await run(outcomeRow("r1"));

      expect(createdRecords().at(-2)).toMatchObject({ field_id: "el-text", value_text: "corrected" });
      expect(resultOf(results, outcomeRow("r1"))).toEqual({ status: "done" });
    });

    test("an outcome that keeps flipping is left to the next run, not looped on", async () => {
      addResponse("r1", { outcome: "lowQuality" });
      // The reviewer is faster than every pass: each Hub call flips the outcome.
      const flip = () => setOutcome("r1", responses.get("r1")?.outcome ? null : "lowQuality");
      vi.mocked(listFeedbackRecords).mockImplementation(() => {
        flip();
        return Promise.resolve(hubOk({ data: [] }));
      });
      vi.mocked(createFeedbackRecordsBatch).mockImplementation((inputs: unknown[]) => {
        flip();
        return Promise.resolve({ results: inputs.map(() => hubOk({ id: "created" })) });
      });

      const results = await run(outcomeRow("r1"));

      expect(resultOf(results, outcomeRow("r1"))).toEqual({ status: "again", delayMs: 0 });
      expect(hubCalls().length).toBeLessThanOrEqual(6);
    });
  });

  describe("the Hub is down", () => {
    test("a mark's cleanup fails softly, deletes nothing, and a later run finishes it", async () => {
      addResponse("r1", { outcome: "lowQuality" });
      vi.mocked(listFeedbackRecords).mockResolvedValueOnce(hubError(503));

      const down = await run(outcomeRow("r1"));

      expect(resultOf(down, outcomeRow("r1"))).toEqual({ status: "failed", error: "hubList:503" });
      expect(deleteFeedbackRecord).not.toHaveBeenCalled();

      listsNext([hubRecord("h1", "r1")]);
      const later = await run(outcomeRow("r1"));

      expect(deleteFeedbackRecord).toHaveBeenCalledWith("h1");
      expect(resultOf(later, outcomeRow("r1"))?.status).toBe("again");
    });

    test("an unreachable Hub (no status) reads as a failure too, never an exception", async () => {
      addResponse("r1", { outcome: "lowQuality" });
      vi.mocked(listFeedbackRecords).mockResolvedValueOnce(hubError(0));

      const results = await run(outcomeRow("r1"));

      expect(resultOf(results, outcomeRow("r1"))).toEqual({ status: "failed", error: "hubList:0" });
    });

    test("a restore's rebuild fails softly and a later run completes it", async () => {
      addResponse("r1");
      vi.mocked(createFeedbackRecordsBatch).mockImplementationOnce((inputs: unknown[]) =>
        Promise.resolve({
          results: inputs.map(() => hubError(503)),
        })
      );

      const down = await run(outcomeRow("r1"));

      expect(resultOf(down, outcomeRow("r1"))).toEqual({ status: "failed", error: "hubReconcile:503" });
      const later = await run(outcomeRow("r1"));
      expect(resultOf(later, outcomeRow("r1"))).toEqual({ status: "done" });
      expect(createdRecords()).toHaveLength(4);
    });
  });

  describe("a batch", () => {
    const ids = Array.from({ length: 100 }, (_, i) => `r${i}`);

    test("100 marks cost a constant number of database reads and a handful of Hub listings", async () => {
      for (const id of ids) addResponse(id, { outcome: "lowQuality" });
      // The Hub's side of 200 records, which the job pages through: 100, 100, then nothing.
      const held = ids.flatMap((id) => [hubRecord(`${id}-a`, id), hubRecord(`${id}-b`, id, "el-nps")]);
      vi.mocked(listFeedbackRecords).mockImplementation(() =>
        Promise.resolve(hubOk({ data: held.slice(0, 100) }))
      );
      vi.mocked(deleteFeedbackRecord).mockImplementation((id: string) => {
        held.splice(
          held.findIndex((record) => record.id === id),
          1
        );
        return Promise.resolve(hubOk({ deleted: true }));
      });

      const results = await reconcileResponseOutcomes(
        ids.map((id) => outcomeRow(id)),
        budget()
      );

      expect(results.size).toBe(100);
      expect(held).toHaveLength(0);
      expect(vi.mocked(deleteFeedbackRecord)).toHaveBeenCalledTimes(200);
      // One read for the responses and one to confirm none changed: not one per response.
      expect(vi.mocked(prisma.response.findMany).mock.calls.length).toBeLessThanOrEqual(3);
      // Removing records needs neither the survey nor its sources.
      expect(vi.mocked(getSurvey)).not.toHaveBeenCalled();
      // 100 responses x 2 records: pages of 100 listed, deleted, then re-listed: nowhere near one listing each.
      expect(vi.mocked(listFeedbackRecords).mock.calls.length).toBeLessThanOrEqual(5);
      // One listing names every response of the batch.
      expect(vi.mocked(listFeedbackRecords).mock.calls[0]?.[0].submission_id).toEqual(ids);
    });

    test("100 restores read the survey and the sources once", async () => {
      for (const id of ids) addResponse(id);

      const results = await reconcileResponseOutcomes(
        ids.map((id) => outcomeRow(id)),
        budget()
      );

      expect(createdRecords()).toHaveLength(200);
      expect([...results.values()].every((r) => r.status === "done")).toBe(true);
      expect(vi.mocked(getSurvey)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(getFeedbackSourcesBySurveyId)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(prisma.response.findMany).mock.calls.length).toBeLessThanOrEqual(3);
    });

    test("an exhausted Hub budget leaves the remaining rows for the next run", async () => {
      for (const id of ids.slice(0, 3)) addResponse(id);

      const results = await reconcileResponseOutcomes(
        ids.slice(0, 3).map((id) => outcomeRow(id)),
        { remaining: 0, deadline: Date.now() + 60_000 }
      );

      expect([...results.values()]).toEqual(Array(3).fill({ status: "again", delayMs: 0 }));
      expect(hubCalls()).toEqual([]);
    });
  });
});
