import { beforeEach, describe, expect, test, vi } from "vitest";
import { processWorkflowScheduleTickJob } from "./process-workflow-schedule-tick-job";

const { runWorkflowScheduleTick, recordWorkflowScheduleTick, info } = vi.hoisted(() => ({
  runWorkflowScheduleTick: vi.fn(),
  recordWorkflowScheduleTick: vi.fn(),
  info: vi.fn(),
}));

vi.mock("./schedule-tick", () => ({ runWorkflowScheduleTick }));
vi.mock("../runner/run-metrics", () => ({ recordWorkflowScheduleTick }));
vi.mock("@formbricks/logger", () => ({ logger: { info } }));

const context = {
  attempt: 1,
  jobId: "job_1",
  jobName: "workflow-schedule.tick",
  maxAttempts: 1,
  queueName: "background-jobs",
};
const data = { scope: "global" } as const;
const quiet = { started: 0, skipped: 0, oldestDueLagMs: null };

beforeEach(() => {
  vi.clearAllMocks();
  runWorkflowScheduleTick.mockResolvedValue(quiet);
});

describe("processWorkflowScheduleTickJob", () => {
  test("runs the tick at the current time and records its metric, also when nothing was due", async () => {
    await processWorkflowScheduleTickJob(data, context);

    expect(runWorkflowScheduleTick).toHaveBeenCalledWith({ now: expect.any(Date) });
    expect(recordWorkflowScheduleTick).toHaveBeenCalledWith(quiet);
    expect(info).not.toHaveBeenCalled();
  });

  test.each([
    ["started a run", { started: 1, skipped: 0, oldestDueLagMs: 2_000 }],
    ["skipped a firing", { started: 0, skipped: 2, oldestDueLagMs: 2_000 }],
  ])("logs the counts when the tick %s", async (_, result) => {
    runWorkflowScheduleTick.mockResolvedValue(result);

    await processWorkflowScheduleTickJob(data, context);

    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: "job_1", scope: "global", ...result }),
      "Workflow schedules fired"
    );
  });

  test("fails the job when the tick fails, recording no metric", async () => {
    runWorkflowScheduleTick.mockRejectedValue(new Error("pool exhausted"));

    await expect(processWorkflowScheduleTickJob(data, context)).rejects.toThrow("pool exhausted");
    expect(recordWorkflowScheduleTick).not.toHaveBeenCalled();
  });
});
