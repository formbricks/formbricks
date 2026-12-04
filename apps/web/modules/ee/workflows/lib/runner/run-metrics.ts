import "server-only";
import { metrics } from "@opentelemetry/api";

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

export const recordWorkflowRunCapWait = (kind: "run" | "http_request"): void =>
  record(() => waitsTotal.add(1, { kind }));

/** `source`: the runner (before a step, or a request cut in flight) or the repair job. */
export const recordWorkflowRunTimeLimitFailure = (source: "runner" | "repair"): void =>
  record(() => timeLimitFailuresTotal.add(1, { source }));

export const recordWorkflowRunInterruptedFailure = (): void => record(() => interruptedFailuresTotal.add(1));
