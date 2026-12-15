import "server-only";
import { metrics } from "@opentelemetry/api";
import { type TWorkflowStepType, ZWorkflowTriggerType } from "@formbricks/workflows";

/**
 * Metrics of the run queue (spec 5.5, "Watching the queue"): runs that wait behind their
 * organization's cap, runs failed by the time limit and runs failed as interrupted. Alerts on them are
 * Cloud monitoring work. No organization or workflow ids as attributes: they are unbounded.
 */
const meter = metrics.getMeter("formbricks.workflows.runs");

const waitsTotal = meter.createCounter("formbricks_workflow_run_cap_waits_total", {
  description: "Workflow runs and \"Don't wait\" requests put back to wait behind their organization's cap",
});

const timeLimitFailuresTotal = meter.createCounter("formbricks_workflow_run_time_limit_failures_total", {
  description: "Workflow runs failed by the run time limit",
});

const interruptedFailuresTotal = meter.createCounter("formbricks_workflow_run_interrupted_failures_total", {
  description: "Workflow runs failed because a step was in progress when the run was interrupted",
});

const record = (add: () => void): void => {
  try {
    add();
  } catch {
    // Telemetry never changes what happens to a run.
  }
};

/*
 * Run outcomes: whether runs succeed. Recorded by every writer of a terminal status (the runner, run
 * admission, the reconcilers), once per run, only by the write that actually ended it. A run the
 * Schedule trigger skipped never ran and is not counted.
 */
const runsFinishedTotal = meter.createCounter("formbricks_workflow_runs_finished_total", {
  description: "Workflow runs that ended, by status, trigger type and whether they were Test runs",
});

const runDuration = meter.createHistogram("formbricks_workflow_run_duration_seconds", {
  // Seconds up to the longest time limit a run can have (1 hour); the SDK's default boundaries are a
  // millisecond scale.
  advice: { explicitBucketBoundaries: [0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600, 1800, 3600] },
  description: "Time from a workflow run's start to its end",
  unit: "s",
});

const stepFailuresTotal = meter.createCounter("formbricks_workflow_step_failures_total", {
  description:
    "Steps of real workflow runs that failed, by step type and whether a later attempt of the run will run them again",
});

export type TWorkflowRunFinishedStatus = "completed" | "failed" | "canceled";

/** The run's trigger type, or `unknown` for a value no release defines: attributes stay a fixed set. */
const toTriggerTypeAttribute = (triggerType: string): string => {
  const parsed = ZWorkflowTriggerType.safeParse(triggerType);
  return parsed.success ? parsed.data : "unknown";
};

/** Call only after the write that moved the run to `status` landed (its update count was 1). */
export const recordWorkflowRunFinished = (run: {
  status: TWorkflowRunFinishedStatus;
  triggerType: string;
  isDryRun: boolean;
  /** Null when the run never started (it ended while queued): no duration is recorded. */
  startedAt: Date | null;
  finishedAt: Date;
}): void =>
  record(() => {
    const triggerType = toTriggerTypeAttribute(run.triggerType);
    runsFinishedTotal.add(1, {
      status: run.status,
      trigger_type: triggerType,
      run_kind: run.isDryRun ? "test" : "live",
    });
    if (run.startedAt) {
      runDuration.record(Math.max(0, run.finishedAt.getTime() - run.startedAt.getTime()) / 1000, {
        status: run.status,
        trigger_type: triggerType,
      });
    }
  });

/**
 * One failed step of a real run (Test runs are not counted). `retryable`: a later attempt of the run
 * will run the step again; false on the run's final attempt and for a failure no attempt can fix.
 */
export const recordWorkflowStepFailure = (stepType: TWorkflowStepType, retryable: boolean): void =>
  record(() => stepFailuresTotal.add(1, { step_type: stepType, retryable }));

export const recordWorkflowRunCapWait = (kind: "run" | "http_request"): void =>
  record(() => waitsTotal.add(1, { kind }));

/** `source`: the runner (before a step, or a request cut in flight) or the repair job. */
export const recordWorkflowRunTimeLimitFailure = (source: "runner" | "repair"): void =>
  record(() => timeLimitFailuresTotal.add(1, { source }));

export const recordWorkflowRunInterruptedFailure = (): void => record(() => interruptedFailuresTotal.add(1));

/*
 * The Schedule trigger's tick (spec 5.4, "Watching the tick"): one count per tick, so an alert can see it
 * go missing, the firings it started and skipped, and how late the oldest due firing was.
 */
const scheduleTicksTotal = meter.createCounter("formbricks_workflow_schedule_ticks_total", {
  description: "Runs of the Schedule trigger's tick",
});

const scheduleFiringsTotal = meter.createCounter("formbricks_workflow_schedule_firings_total", {
  description: "Schedule trigger firings, by outcome: started a run, or skipped",
});

const scheduleLag = meter.createHistogram("formbricks_workflow_schedule_due_lag_seconds", {
  description: "How late the oldest due Schedule trigger firing was when the tick read it",
  unit: "s",
});

export const recordWorkflowScheduleTick = (tick: {
  started: number;
  skipped: number;
  oldestDueLagMs: number | null;
}): void =>
  record(() => {
    scheduleTicksTotal.add(1);
    scheduleFiringsTotal.add(tick.started, { outcome: "started" });
    scheduleFiringsTotal.add(tick.skipped, { outcome: "skipped" });
    scheduleLag.record(Math.max(0, tick.oldestDueLagMs ?? 0) / 1000);
  });
