import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import {
  type TScheduleTriggerConfig,
  type TWorkflowExecutableDefinition,
  type TWorkflowRunStatus,
  type TWorkflowScheduleSkip,
  type TWorkflowTriggerRunPayload,
  WORKFLOW_SCHEDULE_BLOCKING_RUN_STATUSES,
  WORKFLOW_TRIGGERS,
  summarizeMissedFirings,
  toScheduleVariables,
} from "@formbricks/workflows";
import { isDatabasePoolExhaustionError } from "@/lib/jobs/pool-exhaustion";
import { loggableError } from "@/lib/utils/loggable-error";
import { recordWorkflowRunCreatedMeterEvent } from "@/modules/ee/billing/lib/metering";
import { getIsWorkflowsEnabled } from "@/modules/ee/license-check/lib/utils";
import { type DispatchWorkflowRun, dispatchWorkflowRunViaJobs } from "../runner/dispatch";
import { markWorkflowRunDispatched } from "../runner/mark-dispatched";
import { WORKFLOW_SCHEDULE_TICK_BATCH_SIZE, WORKFLOW_SCHEDULE_TICK_TIME_BUDGET_MS } from "./constants";

const UNFINISHED_RUN_STATUSES: ReadonlySet<string> = new Set(WORKFLOW_SCHEDULE_BLOCKING_RUN_STATUSES);

/**
 * The failures that belong to one schedule's firing: the database refusing its rows (a key already
 * taken, a version gone) or the client refusing them, and a time zone the runtime doesn't know. The tick
 * logs them and goes on; the schedule stays due. Anything else, such as an exhausted connection pool or a
 * database that is down, fails the tick, and the next minute's tick tries again.
 */
const isScheduleFiringError = (error: unknown): boolean =>
  !isDatabasePoolExhaustionError(error) &&
  (error instanceof Prisma.PrismaClientKnownRequestError ||
    error instanceof Prisma.PrismaClientValidationError ||
    error instanceof RangeError);

/** `schedule:` and the scheduled time in UTC to the minute: one run per firing (spec 5.4). */
export const toScheduleIdempotencyKey = (scheduledAt: Date): string =>
  `schedule:${scheduledAt.toISOString().slice(0, 16)}Z`;

export interface TWorkflowScheduleTickInput {
  now: Date;
  dispatch?: DispatchWorkflowRun;
  isWorkflowsEnabled?: (organizationId: string) => Promise<boolean>;
  batchSize?: number;
  timeBudgetMs?: number;
  /** Milliseconds since some fixed point, for the time budget; the process clock unless a test sets it. */
  elapsed?: () => number;
}

export interface TWorkflowScheduleTickResult {
  /** Firings that started a run. */
  started: number;
  /** Firings that started none and were recorded as skipped. */
  skipped: number;
  /** How late the oldest due firing was when the tick read it; null when none was due. */
  oldestDueLagMs: number | null;
}

const loadDueSchedules = (now: Date, batchSize: number) =>
  prisma.workflowSchedule.findMany({
    where: { nextRunAt: { lte: now } },
    orderBy: { nextRunAt: "asc" },
    take: batchSize,
    select: {
      id: true,
      workflowId: true,
      workspaceId: true,
      nextRunAt: true,
      workflow: {
        select: {
          status: true,
          versions: { orderBy: { version: "desc" }, take: 1, select: { id: true, definition: true } },
          workspace: {
            select: {
              organizationId: true,
              organization: { select: { billing: { select: { stripeCustomerId: true } } } },
            },
          },
        },
      },
    },
  });

type TDueSchedule = Awaited<ReturnType<typeof loadDueSchedules>>[number];

type TFiring =
  | { kind: "none" }
  | { kind: "fired"; run: { id: string; createdAt: Date } | null; skipped: number };

/** The scheduled time of a schedule's last run, for a skipped row's "the run scheduled for …". */
const readScheduledAt = (payload: TWorkflowTriggerRunPayload | undefined): string | undefined =>
  payload?.type === WORKFLOW_TRIGGERS.SCHEDULE ? payload.scheduledAt : undefined;

/**
 * One firing in one transaction (ADR 0083): the next-run time moves on only if the row still holds the
 * value the tick read, so a second tick, a retried tick or another server finds nothing to do. Then a
 * queued run, or a skipped row when the last run is unfinished, and one skipped row for the firings
 * dropped while no tick ran (ADR 0084).
 */
const fireSchedule = (
  schedule: TDueSchedule,
  config: TScheduleTriggerConfig,
  versionId: string,
  now: Date
): Promise<TFiring> => {
  const dueAt = schedule.nextRunAt;
  const { dropped, next } = summarizeMissedFirings(config, dueAt, now);
  const { workflowId, workspaceId } = schedule;

  return prisma.$transaction(async (tx) => {
    const moved = await tx.workflowSchedule.updateMany({
      where: { id: schedule.id, nextRunAt: dueAt },
      data: { nextRunAt: next },
    });
    if (moved.count !== 1) return { kind: "none" };

    // Read under the row lock the update took, so a run that finished meanwhile counts as finished.
    const current = await tx.workflowSchedule.findUnique({
      where: { id: schedule.id },
      select: { lastRun: { select: { status: true, triggerPayload: true } } },
    });
    const lastRun: { status: TWorkflowRunStatus; triggerPayload: TWorkflowTriggerRunPayload } | null =
      current?.lastRun ?? null;
    const isBlocked = lastRun !== null && UNFINISHED_RUN_STATUSES.has(lastRun.status);

    const firing = toScheduleVariables(dueAt, config.timeZone);
    const payloadOf = (variables: { scheduledAt: string; date: string }, skip?: TWorkflowScheduleSkip) =>
      ({
        type: WORKFLOW_TRIGGERS.SCHEDULE,
        workspaceId,
        ...variables,
        timeZone: config.timeZone,
        triggeredAt: now.toISOString(),
        ...(skip ? { skip } : {}),
      }) satisfies TWorkflowTriggerRunPayload;
    const runRow = { workflowId, workspaceId, workflowVersionId: versionId, triggerType: "schedule" };

    let run: { id: string; createdAt: Date } | null = null;
    let skipped = 0;
    if (isBlocked) {
      const previousScheduledAt = readScheduledAt(lastRun.triggerPayload);
      await tx.workflowRun.create({
        data: {
          ...runRow,
          status: "skipped",
          idempotencyKey: toScheduleIdempotencyKey(dueAt),
          triggerPayload: payloadOf(firing, {
            reason: "previous_run_unfinished",
            count: 1,
            firstScheduledAt: firing.scheduledAt,
            lastScheduledAt: firing.scheduledAt,
            ...(previousScheduledAt ? { previousScheduledAt } : {}),
          }),
        },
      });
      skipped += 1;
    } else {
      run = await tx.workflowRun.create({
        data: {
          ...runRow,
          status: "queued",
          idempotencyKey: toScheduleIdempotencyKey(dueAt),
          triggerPayload: payloadOf(firing),
        },
        select: { id: true, createdAt: true },
      });
      await tx.workflowSchedule.update({ where: { id: schedule.id }, data: { lastRunId: run.id } });
    }

    if (dropped) {
      const first = toScheduleVariables(dropped.first, config.timeZone);
      await tx.workflowRun.create({
        data: {
          ...runRow,
          status: "skipped",
          idempotencyKey: toScheduleIdempotencyKey(dropped.first),
          triggerPayload: payloadOf(first, {
            reason: "not_running",
            count: dropped.count,
            firstScheduledAt: first.scheduledAt,
            lastScheduledAt: toScheduleVariables(dropped.last, config.timeZone).scheduledAt,
            // The firing before them ran late, unless it was skipped too.
            ...(run ? { previousScheduledAt: firing.scheduledAt } : {}),
          }),
        },
      });
      skipped += dropped.count;
    }

    return { kind: "fired", run, skipped };
  });
};

/**
 * Queue and bill a new run. Neither may fail the tick: the run row is the durable record. The meter event
 * is not awaited: on Cloud it is a Stripe call that can take as long as the tick's whole time budget, and
 * awaiting one per firing would fire about one schedule a tick. It logs its own failure and never throws.
 */
const startRun = async (
  schedule: TDueSchedule,
  run: { id: string; createdAt: Date },
  dispatch: DispatchWorkflowRun
): Promise<void> => {
  const { workflowId, workspaceId } = schedule;
  void recordWorkflowRunCreatedMeterEvent({
    stripeCustomerId: schedule.workflow.workspace.organization.billing?.stripeCustomerId,
    workflowRunId: run.id,
    createdAt: run.createdAt,
  });
  try {
    await dispatch({ workflowRunId: run.id, workflowId, workspaceId });
  } catch (error) {
    // Any failure to queue is carried on from on purpose: the queued row is durable and the
    // reconciler, which owns its retry, dispatches it again.
    logger.error(
      { workflowRunId: run.id, workflowId, workspaceId, ...loggableError(error) },
      "Scheduled workflow run persisted but dispatch failed; queued run is orphaned until the reconciler re-dispatches it"
    );
    return;
  }
  await markWorkflowRunDispatched(run.id, workspaceId, new Date(), { workflowId });
};

/** One due schedule in a tick: how many runs it started and how many firings it skipped. */
const tickSchedule = async (
  schedule: TDueSchedule,
  now: Date,
  dispatch: DispatchWorkflowRun,
  isWorkflowsEnabled: (organizationId: string) => Promise<boolean>
): Promise<{ started: number; skipped: number }> => {
  const logContext = { workflowId: schedule.workflowId, workspaceId: schedule.workspaceId };
  const version: { id: string; definition: TWorkflowExecutableDefinition } | undefined =
    schedule.workflow.versions[0];
  const trigger = version?.definition.trigger;
  if (schedule.workflow.status !== "enabled" || trigger?.triggerType !== WORKFLOW_TRIGGERS.SCHEDULE) {
    // Enable, disable and archive keep the row in step; one that isn't belongs to nothing that fires.
    await prisma.workflowSchedule.deleteMany({
      where: { id: schedule.id, nextRunAt: schedule.nextRunAt },
    });
    logger.warn(logContext, "Schedule row of a workflow that is not an enabled Schedule workflow; removed");
    return { started: 0, skipped: 0 };
  }

  if (!(await isWorkflowsEnabled(schedule.workflow.workspace.organizationId))) {
    const { next } = summarizeMissedFirings(trigger.config, schedule.nextRunAt, now);
    await prisma.workflowSchedule.updateMany({
      where: { id: schedule.id, nextRunAt: schedule.nextRunAt },
      data: { nextRunAt: next },
    });
    logger.info(logContext, "Workflows entitlement missing for organization; scheduled firing starts no run");
    return { started: 0, skipped: 0 };
  }

  const firing = await fireSchedule(schedule, trigger.config, version.id, now);
  if (firing.kind === "none") return { started: 0, skipped: 0 };
  if (firing.run) await startRun(schedule, firing.run, dispatch);
  return { started: firing.run ? 1 : 0, skipped: firing.skipped };
};

/**
 * One tick of the Schedule trigger (ADR 0083): finds the schedules whose next-run time has passed, oldest
 * first, and fires each in a transaction of its own until the batch or the time budget is spent. What is
 * left stays due for the next tick, so a tick that is cut off loses nothing. Without the workflows licence
 * a firing starts no run and writes no row; its next-run time still moves on.
 */
export const runWorkflowScheduleTick = async ({
  now,
  dispatch = dispatchWorkflowRunViaJobs,
  isWorkflowsEnabled = getIsWorkflowsEnabled,
  batchSize = WORKFLOW_SCHEDULE_TICK_BATCH_SIZE,
  timeBudgetMs = WORKFLOW_SCHEDULE_TICK_TIME_BUDGET_MS,
  elapsed = () => performance.now(),
}: TWorkflowScheduleTickInput): Promise<TWorkflowScheduleTickResult> => {
  const startedAt = elapsed();
  const due = await loadDueSchedules(now, batchSize);
  const result: TWorkflowScheduleTickResult = {
    started: 0,
    skipped: 0,
    oldestDueLagMs: due[0] ? now.getTime() - due[0].nextRunAt.getTime() : null,
  };

  for (const schedule of due) {
    if (elapsed() - startedAt > timeBudgetMs) break;
    try {
      const fired = await tickSchedule(schedule, now, dispatch, isWorkflowsEnabled);
      result.started += fired.started;
      result.skipped += fired.skipped;
    } catch (error) {
      // One schedule's failure leaves its next-run time where it was, so the next tick tries it again.
      if (!isScheduleFiringError(error)) throw error;
      logger.error(
        { workflowId: schedule.workflowId, workspaceId: schedule.workspaceId, ...loggableError(error) },
        "Scheduled workflow firing failed"
      );
    }
  }

  return result;
};
