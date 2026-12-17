import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  recordWorkflowRunCapWait,
  recordWorkflowRunFinished,
  recordWorkflowRunInterruptedFailure,
  recordWorkflowRunTimeLimitFailure,
  recordWorkflowScheduleTick,
  recordWorkflowStepFailure,
} from "./run-metrics";

const { instruments } = vi.hoisted(() => ({
  instruments: new Map<string, { add: ReturnType<typeof vi.fn>; record: ReturnType<typeof vi.fn> }>(),
}));

vi.mock("@opentelemetry/api", () => {
  const instrument = (name: string) => {
    const created = { add: vi.fn(), record: vi.fn() };
    instruments.set(name, created);
    return created;
  };
  return {
    metrics: { getMeter: () => ({ createCounter: instrument, createHistogram: instrument }) },
  };
});

const instrument = (name: string) => {
  const found = instruments.get(name);
  if (!found) throw new Error(`no instrument ${name}`);
  return found;
};

beforeEach(() => {
  for (const { add, record } of instruments.values()) {
    add.mockReset();
    record.mockReset();
  }
});

describe("recordWorkflowScheduleTick", () => {
  test("counts the tick, its started and skipped firings, and records the oldest firing's lag in seconds", () => {
    recordWorkflowScheduleTick({ started: 3, skipped: 2, oldestDueLagMs: 4_500 });

    expect(instrument("formbricks_workflow_schedule_ticks_total").add).toHaveBeenCalledWith(1);
    expect(instrument("formbricks_workflow_schedule_firings_total").add.mock.calls).toEqual([
      [3, { outcome: "started" }],
      [2, { outcome: "skipped" }],
    ]);
    expect(instrument("formbricks_workflow_schedule_due_lag_seconds").record).toHaveBeenCalledWith(4.5);
  });

  test.each([
    ["nothing was due", null],
    ["the clock put the firing in the future", -2_000],
  ])("records no lag when %s", (_, oldestDueLagMs) => {
    recordWorkflowScheduleTick({ started: 0, skipped: 0, oldestDueLagMs });

    expect(instrument("formbricks_workflow_schedule_due_lag_seconds").record).toHaveBeenCalledWith(0);
  });

  test("a failing metrics exporter never fails the tick", () => {
    instrument("formbricks_workflow_schedule_ticks_total").add.mockImplementation(() => {
      throw new Error("exporter down");
    });

    expect(() => recordWorkflowScheduleTick({ started: 1, skipped: 0, oldestDueLagMs: 0 })).not.toThrow();
  });
});

describe("run queue metrics", () => {
  test("count a wait, a time limit failure and an interruption by their kind, never by organization", () => {
    recordWorkflowRunCapWait("http_request");
    recordWorkflowRunTimeLimitFailure("repair");
    recordWorkflowRunInterruptedFailure();

    expect(instrument("formbricks_workflow_run_cap_waits_total").add).toHaveBeenCalledWith(1, {
      kind: "http_request",
    });
    expect(instrument("formbricks_workflow_run_time_limit_failures_total").add).toHaveBeenCalledWith(1, {
      source: "repair",
    });
    expect(instrument("formbricks_workflow_run_interrupted_failures_total").add).toHaveBeenCalledWith(1);
  });
});

describe("recordWorkflowRunFinished", () => {
  const startedAt = new Date("2026-12-15T10:00:00.000Z");
  const finishedAt = new Date("2026-12-15T10:00:12.500Z");

  test("counts a live run by status, trigger type and kind, and records its duration in seconds", () => {
    recordWorkflowRunFinished({
      status: "completed",
      triggerType: "response.completed",
      isDryRun: false,
      startedAt,
      finishedAt,
    });

    expect(instrument("formbricks_workflow_runs_finished_total").add.mock.calls).toEqual([
      [1, { status: "completed", trigger_type: "response.completed", run_kind: "live" }],
    ]);
    expect(instrument("formbricks_workflow_run_duration_seconds").record.mock.calls).toEqual([
      [12.5, { status: "completed", trigger_type: "response.completed" }],
    ]);
  });

  test("a Test run is counted as run_kind test", () => {
    recordWorkflowRunFinished({
      status: "failed",
      triggerType: "webhook",
      isDryRun: true,
      startedAt,
      finishedAt,
    });

    expect(instrument("formbricks_workflow_runs_finished_total").add).toHaveBeenCalledWith(1, {
      status: "failed",
      trigger_type: "webhook",
      run_kind: "test",
    });
  });

  test("a run that never started is counted without a duration", () => {
    recordWorkflowRunFinished({
      status: "failed",
      triggerType: "schedule",
      isDryRun: false,
      startedAt: null,
      finishedAt,
    });

    expect(instrument("formbricks_workflow_runs_finished_total").add).toHaveBeenCalledWith(1, {
      status: "failed",
      trigger_type: "schedule",
      run_kind: "live",
    });
    expect(instrument("formbricks_workflow_run_duration_seconds").record).not.toHaveBeenCalled();
  });

  test("a trigger type no release defines is reported as unknown, keeping the attribute a fixed set", () => {
    recordWorkflowRunFinished({
      status: "canceled",
      triggerType: "cm9zr4wfl000008l8q9b9d3pm",
      isDryRun: false,
      startedAt,
      finishedAt,
    });

    expect(instrument("formbricks_workflow_runs_finished_total").add).toHaveBeenCalledWith(1, {
      status: "canceled",
      trigger_type: "unknown",
      run_kind: "live",
    });
  });

  test("a failing metrics exporter never fails the run", () => {
    instrument("formbricks_workflow_runs_finished_total").add.mockImplementation(() => {
      throw new Error("exporter down");
    });

    expect(() =>
      recordWorkflowRunFinished({
        status: "completed",
        triggerType: "webhook",
        isDryRun: false,
        startedAt,
        finishedAt,
      })
    ).not.toThrow();
  });
});

describe("recordWorkflowStepFailure", () => {
  test("counts a failed step by its type and whether another attempt may run it", () => {
    recordWorkflowStepFailure("send_email", true);
    recordWorkflowStepFailure("http_request", false);

    expect(instrument("formbricks_workflow_step_failures_total").add.mock.calls).toEqual([
      [1, { step_type: "send_email", retryable: true }],
      [1, { step_type: "http_request", retryable: false }],
    ]);
  });

  test("a failing metrics exporter never fails the step", () => {
    instrument("formbricks_workflow_step_failures_total").add.mockImplementation(() => {
      throw new Error("exporter down");
    });

    expect(() => recordWorkflowStepFailure("send_email", true)).not.toThrow();
  });
});
