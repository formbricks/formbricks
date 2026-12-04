import { WorkflowNotExecutableError } from "../errors";
import { getNextScheduledTime } from "../schedule/next-run";
import type { TWorkflowExecutableDefinition } from "../types/document";
import { WORKFLOW_TRIGGERS } from "../types/triggers/enum";
import {
  WORKFLOW_SCHEDULE_BLOCKING_RUN_STATUSES,
  WORKFLOW_SCHEDULE_LIMITS,
} from "../types/triggers/schedule";
import type { WorkflowRunListRow, WorkflowsDb, WorkflowsTransaction } from "./ports";

/**
 * What the Workflows service writes and reads for the Schedule trigger (ADR 0083, 0084): the schedule's
 * row on enable, under the workspace's limit, and a Schedule run's payload for the run list.
 */

/** The field the Schedule limit's refusal names: the trigger it applies to. */
export const WORKFLOW_SCHEDULE_LIMIT_FIELD = "definition.trigger";

/** The refusal of the 51st enabled Schedule workflow in a workspace; the text names the limit. */
export const workflowScheduleLimitError = (): WorkflowNotExecutableError => {
  const message = `Could not enable the workflow: this workspace already has ${WORKFLOW_SCHEDULE_LIMITS.maxEnabledPerWorkspace} enabled workflows with a Schedule trigger. Disable one of them first.`;
  return new WorkflowNotExecutableError(
    [{ name: WORKFLOW_SCHEDULE_LIMIT_FIELD, reason: message, code: "limit_exceeded" }],
    message
  );
};

/**
 * Inserts the schedule's row of a workflow being enabled (ADR 0083), with the next time strictly after
 * now, so enabling never starts a run. The workspace's enables are serialized by a transaction-scoped
 * advisory lock, so two enables at once can't both pass the limit of 50. A run the schedule started
 * before it was disabled may still be waiting; it becomes the row's last run, so the next firing is
 * skipped while it is unfinished, as if the schedule had never been off (spec 5.4).
 */
export const insertWorkflowSchedule = async (
  tx: WorkflowsTransaction,
  { workflowId, workspaceId }: { workflowId: string; workspaceId: string },
  definition: TWorkflowExecutableDefinition,
  now: Date
): Promise<void> => {
  const { trigger } = definition;
  if (trigger.triggerType !== WORKFLOW_TRIGGERS.SCHEDULE) return;

  const lockKey = `workflow-schedules:${workspaceId}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
  const enabled = await tx.workflowSchedule.count({
    where: { workspaceId, workflowId: { not: workflowId } },
  });
  if (enabled >= WORKFLOW_SCHEDULE_LIMITS.maxEnabledPerWorkspace) throw workflowScheduleLimitError();

  const nextRunAt = getNextScheduledTime(trigger.config, now);
  const unfinished = await tx.workflowRun.findFirst({
    where: {
      workflowId,
      workspaceId,
      triggerType: WORKFLOW_TRIGGERS.SCHEDULE,
      isDryRun: false,
      status: { in: [...WORKFLOW_SCHEDULE_BLOCKING_RUN_STATUSES] },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  const lastRunId = unfinished?.id ?? null;
  await tx.workflowSchedule.upsert({
    where: { workflowId },
    create: { workflowId, workspaceId, nextRunAt, lastRunId },
    update: { nextRunAt, lastRunId },
  });
};

/**
 * The run list leaves out every trigger payload; a Schedule run's is read back in one query for the
 * page, so its row can show the scheduled time and why a firing was skipped.
 */
export const withScheduleTriggerPayloads = async (
  prisma: WorkflowsDb,
  runs: WorkflowRunListRow[]
): Promise<WorkflowRunListRow[]> => {
  const ids = runs.filter((run) => run.triggerType === WORKFLOW_TRIGGERS.SCHEDULE).map((run) => run.id);
  if (ids.length === 0) return runs;
  const payloads = new Map(
    (
      await prisma.workflowRun.findMany({
        where: { id: { in: ids } },
        orderBy: [],
        take: ids.length,
        omit: { data: true, testRunDefinition: true },
        include: { workflow: { select: { name: true } } },
      })
    ).map((row) => [row.id, row.triggerPayload])
  );
  return runs.map((run) => {
    const triggerPayload = payloads.get(run.id);
    return triggerPayload ? { ...run, triggerPayload } : run;
  });
};
