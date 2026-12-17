/**
 * The errors the run queue, its cap and the run time limit write on a run or a step (ADR 0087, 0088).
 * Stored on the row like every run error and shown as they are in run detail, the API and MCP. The
 * wording is the settled one from the Part 3 UI mock.
 */

/** A run over its time limit; also the run's error when an HTTP request in flight was cut at it. */
export const WORKFLOW_RUN_TIME_LIMIT_ERROR = "Run time limit reached";

/** The step of an HTTP request that was cut at the run's deadline while it waited for an answer. */
export const WORKFLOW_HTTP_REQUEST_CUT_AT_TIME_LIMIT_ERROR =
  "Run time limit reached. The request was cut off while it waited for an answer, so it may or may not have reached its target.";

/** A run whose server stopped in the middle of a step: that step's outcome is unknown and never retried. */
export const WORKFLOW_RUN_INTERRUPTED_ERROR = "The run was interrupted while a step was in progress";

/** What the step that was in progress says, by what it may have done outside the run. */
export const getWorkflowStepInterruptedError = (stepType: string): string => {
  const prefix = "This step was in progress when the run was interrupted.";
  switch (stepType) {
    case "send_email":
      return `${prefix} The email may or may not have been sent, and the step is never run again.`;
    case "create_invite":
      return `${prefix} The invite may or may not have been created, and the step is never run again.`;
    case "http_request":
      return `${prefix} The request may or may not have reached its target, and the step is never run again.`;
    default:
      return `${prefix} Its outcome is unknown, and the step is never run again.`;
  }
};

/** A run that waited behind its organization's cap for 24 hours. */
export const WORKFLOW_RUN_WAITED_TOO_LONG_ERROR =
  "The run waited 24 hours for a free slot and was not executed.";

/** A "Don't wait" HTTP request that waited behind its organization's cap for 24 hours. */
export const WORKFLOW_HTTP_REQUEST_WAITED_TOO_LONG_ERROR =
  "The request waited 24 hours for a free slot and was not sent.";

/** A "Don't wait" HTTP request still sending 10 minutes after it got its slot. */
export const WORKFLOW_HTTP_REQUEST_STUCK_SENDING_ERROR =
  "The HTTP request was still sending 10 minutes after it started and was marked failed; it may or may not have reached its target";
