import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  recordWorkflowRunCapWait,
  recordWorkflowRunInterruptedFailure,
  recordWorkflowRunTimeLimitFailure,
  recordWorkflowScheduleTick,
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
