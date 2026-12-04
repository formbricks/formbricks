import type {
  TWorkflowListItem,
  TWorkflowResource,
  TWorkflowRunListItem,
  TWorkflowRunLogResource,
  TWorkflowRunResource,
  TWorkflowRunSummary,
} from "../contracts";
import { maskWorkflowSecretHeaders } from "../secret-headers/headers";
import type {
  WorkflowRowWithLastRun,
  WorkflowRunListRow,
  WorkflowRunLogRow,
  WorkflowRunRow,
  WorkflowRunWithLogsRow,
} from "../services/ports";
import type { TWorkflowDefinition } from "../types/document";
import { WORKFLOW_TRIGGERS } from "../types/triggers/enum";
import { describeWorkflowRunSteps } from "./run-detail";

/**
 * Map Prisma rows to the public v3 resource shapes. Serializer output is validated against the
 * Zod resource schemas at the handler boundary, so these functions stay simple: ISO date strings,
 * explicit nulls, and derived `triggerType` / `surveyId` read from the (already-validated, typed)
 * definition JSON. The definition is intentionally NOT re-parsed here.
 */

const toIso = (date: Date | null): string | null => (date ? date.toISOString() : null);

export const toWorkflowRunSummary = (run: WorkflowRunRow): TWorkflowRunSummary => ({
  id: run.id,
  workflowId: run.workflowId,
  workspaceId: run.workspaceId,
  workflowVersionId: run.workflowVersionId,
  status: run.status,
  isDryRun: run.isDryRun,
  // `triggerType` is a `String` column (see WorkflowRunRow in ports.ts); the union is enforced by
  // `validateOutput(ZWorkflowRunSummary, …)` at the handler boundary, so this narrowing cast is safe.
  triggerType: run.triggerType as TWorkflowRunSummary["triggerType"],
  surveyId: run.surveyId,
  responseId: run.responseId,
  error: run.error,
  attempt: run.attempt,
  createdAt: run.createdAt.toISOString(),
  updatedAt: run.updatedAt.toISOString(),
  startedAt: toIso(run.startedAt),
  finishedAt: toIso(run.finishedAt),
  queuedReason: getWorkflowRunQueuedReason(run),
  ...getWorkflowRunSchedule(run),
});

/** A Schedule run's scheduled time and, for a skipped one, why; read from its trigger payload. */
const getWorkflowRunSchedule = (
  run: Pick<WorkflowRunRow, "triggerPayload">
): Pick<TWorkflowRunSummary, "scheduledAt" | "skip"> =>
  run.triggerPayload?.type === WORKFLOW_TRIGGERS.SCHEDULE
    ? { scheduledAt: run.triggerPayload.scheduledAt, skip: run.triggerPayload.skip ?? null }
    : { scheduledAt: null, skip: null };

/**
 * A run waits behind its organization's cap while it is `queued` with its next check recorded: the
 * runner sets `nextAttemptAt` when it puts the run back and clears it when the run takes its slot.
 */
export const getWorkflowRunQueuedReason = (
  run: Pick<WorkflowRunRow, "status" | "nextAttemptAt">
): TWorkflowRunSummary["queuedReason"] =>
  run.status === "queued" && run.nextAttemptAt ? "organization_concurrency_limit" : null;

export const toWorkflowRunListItem = (run: WorkflowRunListRow): TWorkflowRunListItem => ({
  ...toWorkflowRunSummary(run),
  workflowName: run.workflow.name,
});

export const toWorkflowRunLogResource = (log: WorkflowRunLogRow): TWorkflowRunLogResource => ({
  id: log.id,
  runId: log.runId,
  sequence: log.sequence,
  stepId: log.stepId,
  stepType: log.stepType,
  status: log.status,
  input: log.input,
  output: log.output,
  error: log.error,
  startedAt: toIso(log.startedAt),
  finishedAt: toIso(log.finishedAt),
});

export const toWorkflowRunResource = (run: WorkflowRunWithLogsRow): TWorkflowRunResource => ({
  ...toWorkflowRunSummary(run),
  triggerPayload: run.triggerPayload,
  data: run.data,
  logs: run.logs.map(toWorkflowRunLogResource),
  idempotencyKey: run.idempotencyKey,
  nextAttemptAt: toIso(run.nextAttemptAt),
  lastErrorAt: toIso(run.lastErrorAt),
  callerIp: run.callerIp,
  workflowVersionNumber: run.workflowVersion?.version ?? null,
  // A run whose content was deleted has empty step logs; reading them would describe what did not happen.
  steps: describeWorkflowRunSteps(run.logs, run.data.notTaken, { withDetail: run.contentDeletedAt === null }),
  contentDeletedAt: toIso(run.contentDeletedAt),
  contentRetentionDays: run.contentRetentionDays,
});

/** The resource's `triggerType` and `surveyId`, which are not columns but read off the trigger. */
export const deriveWorkflowTrigger = (
  definition: Pick<TWorkflowDefinition, "trigger">
): Pick<TWorkflowListItem, "triggerType" | "surveyId"> => {
  const { trigger } = definition;
  return {
    triggerType: trigger?.triggerType ?? null,
    surveyId: trigger?.triggerType === WORKFLOW_TRIGGERS.RESPONSE_COMPLETED ? trigger.config.surveyId : null,
  };
};

export const toWorkflowListItem = (row: WorkflowRowWithLastRun): TWorkflowListItem => {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    description: row.description,
    status: row.status,
    ...deriveWorkflowTrigger(row.definition),
    createdBy: row.createdBy,
    creator: row.creator ? { name: row.creator.name } : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    lastRun: row.runs[0] ? toWorkflowRunSummary(row.runs[0]) : null,
    runCount: row._count.runs,
    nextRunAt: toIso(row.schedule?.nextRunAt ?? null),
  };
};

/**
 * Secret headers read as `{name, secret: true, isSet, boundOrigin?}`: never a value or a stored secret
 * id; `boundOrigin` is where a stored value is sent (ADR 0051).
 */
export const toWorkflowResource = (row: WorkflowRowWithLastRun): TWorkflowResource => ({
  ...toWorkflowListItem(row),
  definition: maskWorkflowSecretHeaders(
    row.definition,
    new Map((row.secrets ?? []).map((secret) => [secret.id, secret.boundOrigin]))
  ),
});
