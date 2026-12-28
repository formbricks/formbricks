import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { env } from "@/lib/env";
import { loggableError } from "@/lib/utils/loggable-error";
import { captureWorkflowRunFailed } from "@/modules/ee/workflows/lib/analytics/run-failure";
import { toJsonRecord } from "./json-record";
import {
  WORKFLOW_RUN_ORPHAN_MAX_AGE_MS,
  WORKFLOW_RUN_RECONCILE_BATCH_SIZE,
  WORKFLOW_TEST_RUN_INTERRUPTED_MAX_AGE_MS,
} from "./reconcile-constants";
import {
  WORKFLOW_HTTP_REQUEST_STUCK_SENDING_ERROR,
  WORKFLOW_HTTP_REQUEST_WAITED_TOO_LONG_ERROR,
  WORKFLOW_RUN_INTERRUPTED_ERROR,
  WORKFLOW_RUN_TIME_LIMIT_ERROR,
  getWorkflowStepInterruptedError,
} from "./run-errors";
import { WORKFLOW_HTTP_REQUEST_STUCK_SENDING_MAX_AGE_MS, WORKFLOW_RUN_DEADLINE_GRACE_MS } from "./run-limits";
import {
  recordWorkflowRunFinished,
  recordWorkflowRunInterruptedFailure,
  recordWorkflowRunTimeLimitFailure,
} from "./run-metrics";

interface ReconcileStuckRunningWorkflowRunsInput {
  /** Injected clock for deterministic staleness-threshold tests; defaults to wall-clock. */
  now?: Date;
  logContext?: Record<string, unknown>;
}

/** A step row a "Don't wait" HTTP request handed to its own job: the job owns it, not the run. */
const isHandedOffStep = (step: { stepType: string; output: unknown }): boolean =>
  step.stepType === "http_request" && toJsonRecord(step.output).mode === "dont_wait";

export interface ReconcileStuckRunningWorkflowRunsResult {
  scanned: number;
  recovered: number;
  stepsSkipped: number;
}

/**
 * Periodic reconciler for the **execution-side orphan** (ADR 0088): a real run still `running` 2 minutes
 * after its deadline (`startedAt` + `WORKFLOW_RUN_TIME_LIMIT_MS` + `WORKFLOW_RUN_DEADLINE_GRACE_MS`). A
 * live run checks its deadline before each step and an HTTP try ends at it, so by then no owner can be
 * racing: its server died mid-step, or it was handed over and never picked up again.
 *
 * - **Which error:** "The run was interrupted while a step was in progress" when a step of the run began
 *   and never finished (a `running` row other than a "Don't wait" request, which its job owns), otherwise
 *   "Run time limit reached".
 * - **Recover, don't resume:** a step in progress may have sent its email or call, so it is never run
 *   again. It is marked `skipped` with `outcomeUnknown: true` in its output ("Outcome unknown" in run
 *   detail) and an error that says what may have happened. `skipped` matches no claim path, where
 *   `failed` would re-arm a send.
 * - **Run first, then steps, in one transaction per run:** the run is claimed for failure with a
 *   status-guarded write; only when that wins are its steps touched, and a run that can't be written rolls
 *   back alone and stays eligible for the next sweep.
 * - **A run this job failed stops at its next step**, because the runner checks the run's status there.
 * - **Bounded / isolated:** one batch per tick, oldest start first. Running-state cardinality is tiny.
 */
export const reconcileStuckRunningWorkflowRuns = async ({
  now = new Date(),
  logContext,
  timeLimitMs = env.WORKFLOW_RUN_TIME_LIMIT_MS,
}: ReconcileStuckRunningWorkflowRunsInput & {
  timeLimitMs?: number;
}): Promise<ReconcileStuckRunningWorkflowRunsResult> => {
  const staleThreshold = new Date(now.getTime() - timeLimitMs - WORKFLOW_RUN_DEADLINE_GRACE_MS);

  // On the `status = 'running'` prefix of @@index([status, createdAt]); the set is tiny. A run claimed
  // by a release that wrote no `startedAt` is judged by its last write.
  const stuck = await prisma.workflowRun.findMany({
    where: {
      status: "running",
      isDryRun: false,
      OR: [{ startedAt: { lt: staleThreshold } }, { startedAt: null, updatedAt: { lt: staleThreshold } }],
    },
    orderBy: { startedAt: "asc" },
    take: WORKFLOW_RUN_RECONCILE_BATCH_SIZE,
    select: {
      id: true,
      workflowId: true,
      workspaceId: true,
      startedAt: true,
      updatedAt: true,
      // Only for the failure analytics and metrics below; the recovery itself needs neither.
      triggerType: true,
      attempt: true,
      logs: { where: { status: "running" }, select: { id: true, stepType: true, output: true } },
    },
  });

  let recovered = 0;
  let stepsSkipped = 0;

  for (const run of stuck) {
    const runLogContext = {
      ...logContext,
      workflowRunId: run.id,
      workflowId: run.workflowId,
      workspaceId: run.workspaceId,
    };
    const inProgress = run.logs.filter((step) => !isHandedOffStep(step));
    const interrupted = inProgress.length > 0;

    try {
      const skipped = await prisma.$transaction(async (tx) => {
        // Tenant- and status-guarded: only a run still `running` is ours to recover.
        const failed = await tx.workflowRun.updateMany({
          where: { id: run.id, workspaceId: run.workspaceId, status: "running" },
          data: {
            status: "failed",
            error: interrupted ? WORKFLOW_RUN_INTERRUPTED_ERROR : WORKFLOW_RUN_TIME_LIMIT_ERROR,
            lastErrorAt: now,
            finishedAt: now,
          },
        });
        if (failed.count === 0) return null;
        let count = 0;
        for (const step of inProgress) {
          const written = await tx.workflowRunLog.updateMany({
            where: { id: step.id, status: "running" },
            data: {
              status: "skipped",
              error: getWorkflowStepInterruptedError(step.stepType),
              output: { ...toJsonRecord(step.output), outcomeUnknown: true },
              finishedAt: now,
            },
          });
          count += written.count;
        }
        return count;
      });
      if (skipped === null) continue;

      recovered += 1;
      stepsSkipped += skipped;
      if (interrupted) recordWorkflowRunInterruptedFailure();
      else recordWorkflowRunTimeLimitFailure("repair");
      // The scan reads only real runs.
      recordWorkflowRunFinished({
        status: "failed",
        triggerType: run.triggerType,
        isDryRun: false,
        startedAt: run.startedAt,
        finishedAt: now,
      });

      // This reconciler is one of the writers of a terminal `failed`, so it reports the failure like the
      // runner does (ENG-2851).
      await captureWorkflowRunFailed({
        runId: run.id,
        workflowId: run.workflowId,
        workspaceId: run.workspaceId,
        triggerType: run.triggerType,
        errorKind: interrupted ? "interrupted" : "time_limit",
        attempt: run.attempt,
      });

      logger.warn(
        {
          ...runLogContext,
          startedAt: run.startedAt,
          updatedAt: run.updatedAt,
          stepsSkipped: skipped,
          interrupted,
        },
        "Workflow run still running after its deadline; marked failed"
      );
    } catch (error) {
      // Isolate per run: a single recovery failure must not abort the sweep; the next tick retries.
      logger.error(
        { ...runLogContext, ...loggableError(error) },
        "Failed to recover stuck running workflow run"
      );
    }
  }

  return { scanned: stuck.length, recovered, stepsSkipped };
};

/**
 * "Don't wait" HTTP requests still sending (ENG-7179, ADR 0047, 0088), on their own row only; the run
 * is left alone (a "Don't wait" call never fails it):
 * - one still `sending` 10 minutes after it got its slot (`deliveryStartedAt`, stamped by its job just
 *   before it sends) is marked failed, "may or may not have reached its target": its job died mid-send.
 *   Its 4 tries of 30 seconds end after about 2 minutes. Counting from the slot keeps a request that only
 *   waited behind the cap from being reported as possibly sent.
 * - one that never got a slot and was handed off 24 hours ago is marked failed unsent: its job was lost
 *   while it waited.
 * Each write is guarded on `running`, so a job that finishes in between keeps its own outcome. The JSON
 * stamp is compared in SQL, so the query picks exactly these rows; `startedAt` (never later than the
 * stamp) narrows it on @@index([status, startedAt]).
 */
export const failStuckSendingHttpRequests = async ({
  now = new Date(),
  logContext,
}: ReconcileStuckRunningWorkflowRunsInput): Promise<{ scanned: number; failed: number }> => {
  const slotThreshold = new Date(now.getTime() - WORKFLOW_HTTP_REQUEST_STUCK_SENDING_MAX_AGE_MS);
  const waitThreshold = new Date(now.getTime() - WORKFLOW_RUN_ORPHAN_MAX_AGE_MS);
  const stuck = await prisma.$queryRaw<
    { id: string; runId: string; stepId: string; output: unknown; hasSlot: boolean }[]
  >`
    SELECT "id", "runId", "stepId", "output", ("output"->>'deliveryStartedAt') IS NOT NULL AS "hasSlot"
    FROM "WorkflowRunLog"
    WHERE "status" = 'running'
      AND "stepType" = 'http_request'
      AND "startedAt" < ${slotThreshold}
      AND "output"->>'delivery' = 'sending'
      AND (
        (("output"->>'deliveryStartedAt') IS NOT NULL
          AND ("output"->>'deliveryStartedAt')::timestamptz < ${slotThreshold})
        OR (("output"->>'deliveryStartedAt') IS NULL AND "startedAt" < ${waitThreshold})
      )
    ORDER BY "startedAt" ASC
    LIMIT ${WORKFLOW_RUN_RECONCILE_BATCH_SIZE}`;

  let failed = 0;
  for (const row of stuck) {
    try {
      const output = toJsonRecord(row.output);
      const written = await prisma.workflowRunLog.updateMany({
        where: { id: row.id, status: "running" },
        data: {
          status: "failed",
          error: row.hasSlot
            ? WORKFLOW_HTTP_REQUEST_STUCK_SENDING_ERROR
            : WORKFLOW_HTTP_REQUEST_WAITED_TOO_LONG_ERROR,
          finishedAt: now,
          output: { ...output, delivery: "failed" },
        },
      });
      failed += written.count;
    } catch (error) {
      // A database error for this row is logged and the batch goes on; anything else is a bug and
      // fails the job. By name and code only: a Prisma message can quote the step's recorded request.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError)) throw error;
      logger.error(
        {
          ...logContext,
          ...loggableError(error),
          code: error.code,
          workflowRunId: row.runId,
          stepId: row.stepId,
        },
        "Failed to mark a stuck sending HTTP request failed"
      );
    }
  }
  if (failed > 0)
    logger.warn({ ...logContext, failed }, "Stuck sending workflow HTTP requests marked failed");
  return { scanned: stuck.length, failed };
};

const INTERRUPTED_TEST_RUN_ERROR = "Test run was interrupted";
const UNFINISHED_STATUSES = ["queued", "running"] as const;

/**
 * Test runs whose request was cut short (ENG-7354). A Test run executes inside the request that
 * started it (ADR 0049), so a run still `queued` or `running` 10 minutes after it was created will
 * never finish: it is marked `failed` with "Test run was interrupted", and its in-flight steps
 * `skipped`. It is never queued, since a worker would run it with the real effects, and not reported
 * as a workflow failure, like any Test run. Writes are guarded on the run still being unfinished, so a
 * run that finishes in between keeps its own outcome. Served by `@@index([status, createdAt])`.
 */
export const failInterruptedTestRuns = async ({
  now = new Date(),
  logContext,
}: ReconcileStuckRunningWorkflowRunsInput): Promise<{ scanned: number; failed: number }> => {
  const interrupted = await prisma.workflowRun.findMany({
    where: {
      status: { in: [...UNFINISHED_STATUSES] },
      isDryRun: true,
      createdAt: { lt: new Date(now.getTime() - WORKFLOW_TEST_RUN_INTERRUPTED_MAX_AGE_MS) },
    },
    orderBy: { createdAt: "asc" },
    take: WORKFLOW_RUN_RECONCILE_BATCH_SIZE,
    // `triggerType` and `startedAt` only for the run metrics below.
    select: { id: true, workspaceId: true, triggerType: true, startedAt: true },
  });
  if (interrupted.length === 0) return { scanned: 0, failed: 0 };

  let failed = 0;
  for (const run of interrupted) {
    // One transaction per run, so a run is never left failed with a step still running, and a run that
    // can't be written (a lock, a timeout) rolls back alone and stays eligible for the next sweep.
    try {
      const count = await prisma.$transaction(async (tx) => {
        const result = await tx.workflowRun.updateMany({
          where: {
            id: run.id,
            workspaceId: run.workspaceId,
            isDryRun: true,
            status: { in: [...UNFINISHED_STATUSES] },
          },
          data: { status: "failed", error: INTERRUPTED_TEST_RUN_ERROR, lastErrorAt: now, finishedAt: now },
        });
        if (result.count === 0) return 0;
        // A Test run's effects are fakes, so a step left `running` sent nothing.
        await tx.workflowRunLog.updateMany({
          where: { runId: run.id, run: { workspaceId: run.workspaceId }, status: "running" },
          data: { status: "skipped", error: INTERRUPTED_TEST_RUN_ERROR, finishedAt: now },
        });
        return result.count;
      });
      failed += count;
      // Counted once the transaction that failed it has committed, as a Test run.
      if (count > 0) {
        recordWorkflowRunFinished({
          status: "failed",
          triggerType: run.triggerType,
          isDryRun: true,
          startedAt: run.startedAt,
          finishedAt: now,
        });
      }
    } catch (error) {
      logger.error(
        { ...logContext, ...loggableError(error), workflowRunId: run.id, workspaceId: run.workspaceId },
        "Could not mark an interrupted Test run failed"
      );
    }
  }

  if (failed > 0) logger.warn({ ...logContext, failed }, "Interrupted Test runs marked failed");
  return { scanned: interrupted.length, failed };
};
