import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/lib/utils/loggable-error";
import { captureWorkflowRunFailed } from "@/modules/ee/workflows/lib/analytics/run-failure";
import { type DispatchWorkflowRun } from "./dispatch";
import { markWorkflowRunDispatched } from "./mark-dispatched";
import {
  WORKFLOW_RUN_ORPHAN_MAX_AGE_MS,
  WORKFLOW_RUN_ORPHAN_MIN_AGE_MS,
  WORKFLOW_RUN_RECONCILE_BATCH_SIZE,
} from "./reconcile-constants";
import { WORKFLOW_RUN_WAITED_TOO_LONG_ERROR } from "./run-errors";
import { recordWorkflowRunFinished } from "./run-metrics";

interface AgedOutOrphan {
  id: string;
  workflowId: string;
  workspaceId: string;
  createdAt: Date;
  dispatchedAt: Date | null;
  /** Set while the run waits behind its organization's cap (ADR 0087). */
  nextAttemptAt: Date | null;
  triggerType: string;
  attempt: number;
}

/**
 * Commits the terminal failure for a run past the reconcile age ceiling and reports it. Returns
 * whether this sweep owns that verdict: a 0-row result means a concurrent claim (queued → running)
 * won, and then the run is neither counted nor reported here.
 *
 * The two losses are named apart: a run with `dispatchedAt` set was handed off and never executed,
 * one without was never handed off at all.
 */
const failAgedOutOrphan = async (
  orphan: AgedOutOrphan,
  now: Date,
  runLogContext: Record<string, unknown>
): Promise<boolean> => {
  const wasDispatched = orphan.dispatchedAt !== null;
  // A run that waited behind the cap was picked up, and has its own error (spec 5.5); one never picked
  // up keeps today's.
  const waitedForSlot = orphan.nextAttemptAt !== null;
  let error = "Workflow run was never dispatched and exceeded the reconcile age ceiling";
  if (wasDispatched)
    error = "Workflow run was dispatched but never executed and exceeded the reconcile age ceiling";
  let errorKind = wasDispatched ? "dispatched_never_executed" : "never_dispatched";
  if (waitedForSlot) {
    error = WORKFLOW_RUN_WAITED_TOO_LONG_ERROR;
    errorKind = "waited_for_slot";
  }
  // Tenant- and status-guarded so a concurrent claim wins and no foreign workspace's row is touched.
  const failed = await prisma.workflowRun.updateMany({
    where: { id: orphan.id, workspaceId: orphan.workspaceId, status: "queued" },
    data: {
      status: "failed",
      error,
      lastErrorAt: now,
      finishedAt: now,
    },
  });
  if (failed.count === 0) return false;
  // Still queued, so it never started: no duration. The scan reads only real runs.
  recordWorkflowRunFinished({
    status: "failed",
    triggerType: orphan.triggerType,
    isDryRun: false,
    startedAt: null,
    finishedAt: now,
  });

  logger.warn(
    { ...runLogContext, createdAt: orphan.createdAt },
    "Orphaned workflow run exceeded reconcile age ceiling; marked failed"
  );
  // Reported like the runner's own terminal failure (ENG-2851): a lost dispatch reaches the
  // snapshot's `runs_24h_failed`, so it has to reach `workflow_run_failed` too.
  await captureWorkflowRunFailed({
    runId: orphan.id,
    workflowId: orphan.workflowId,
    workspaceId: orphan.workspaceId,
    triggerType: orphan.triggerType,
    errorKind,
    attempt: orphan.attempt,
  });
  return true;
};

interface ReconcileOrphanedWorkflowRunsInput {
  /** Injected so the reconciler stays backend-neutral and unit-testable (same port the producer uses). */
  dispatch: DispatchWorkflowRun;
  /** Injected clock for deterministic age-threshold tests; defaults to wall-clock. */
  now?: Date;
  logContext?: Record<string, unknown>;
}

export interface ReconcileOrphanedWorkflowRunsResult {
  scanned: number;
  redispatched: number;
  agedOutFailed: number;
  /**
   * Of the re-dispatched runs, how many had never been handed off (`dispatchedAt IS NULL`) — genuine
   * producer-side orphans. The remainder were already dispatched but still `queued` (executor lag or a
   * lost job), re-dispatched idempotently. Lets operators tell a producer-dispatch problem from an
   * executor-throughput one.
   */
  neverDispatched: number;
}

/**
 * Periodic reconciler for the **producer-side orphan**: a `WorkflowRun` persisted `queued` whose
 * dispatch never landed (the process died or the Redis enqueue failed after the row was committed —
 * see `createAndDispatchWorkflowRun`). It finds `queued` runs older than the grace window and
 * re-dispatches them through the same idempotent port (`dispatchWorkflowRunViaJobs`, deterministic
 * `jobId = run.id`): a no-op if a job still exists, a genuine recovery if it was lost.
 *
 * - **Scope:** only real runs (`isDryRun: false`); `running` is the sibling sweep's concern
 *   (`reconcile-stuck-running-runs.ts`), and `completed` / `failed` / `canceled` are terminal and never
 *   touched (execution-failure retry is the executor's concern, not the reconciler's).
 * - **Ceiling:** a run still `queued` past `WORKFLOW_RUN_ORPHAN_MAX_AGE_MS` is treated as permanently
 *   un-dispatchable and marked `failed` (bounds the loop; surfaces the stuck run) instead of being
 *   re-dispatched forever.
 * - **Re-dispatch vs. ceiling:** the deterministic `jobId` makes re-dispatch a no-op while a job of
 *   that id is still retained, including a terminally `failed` one. Retention is not absolute:
 *   `removeOnFail` is age 7d *and* `count: 5000` (`packages/jobs/src/constants.ts`), so under a large
 *   failure backlog a failed job can be count-evicted well inside the 24h ceiling, and a later
 *   re-dispatch then genuinely re-runs it instead of leaving it to age out. That re-run is safe —
 *   per-step send idempotency plus the terminal-status guard make it a clean resume or a no-op. So the
 *   boundary is: re-dispatch recovers a run whose job is gone (never created, or evicted) and no-ops
 *   while the job is retained, with the ceiling as the backstop — not an absolute 7d-vs-24h rule. (The
 *   executor marks its own runs terminal on the final attempt, so a job coexisting with a still-`queued`
 *   row is only reachable when claiming never reached the `queued → running` write.)
 * - **Bounded:** one batch per tick; a larger backlog drains over subsequent ticks (re-dispatch is
 *   idempotent, so re-selecting the same still-`queued` run next tick is harmless).
 * - **Safe under concurrency:** every write is status-guarded (`status: "queued"`) so a run claimed
 *   `queued → running` between the scan and the write is never clobbered; and re-dispatch idempotency
 *   means overlapping sweeps cannot double-dispatch.
 * - **Dispatch marker (ENG-1658):** the scan still re-dispatches *every* eligible `queued` run (so a
 *   Redis-loss recovery re-creates all lost jobs via the idempotent port — the `dispatchedAt IS NULL`
 *   fact is deliberately *not* used to filter the scan, which would strand dispatched-but-lost runs).
 *   Instead `dispatchedAt` distinguishes outcomes: a run with `dispatchedAt IS NULL` is a genuine
 *   never-handed-off producer orphan (counted as `neverDispatched`, and stamped on this first
 *   re-dispatch); one with `dispatchedAt` set was already handed off (executor lag or a lost job) and is
 *   re-dispatched idempotently but neither counted nor re-stamped. Gives operators a producer-dispatch
 *   vs executor-throughput signal from a DB fact.
 * - **Isolated:** one run's failure is logged and skipped so it never aborts the sweep.
 */
export const reconcileOrphanedWorkflowRuns = async ({
  dispatch,
  now = new Date(),
  logContext,
}: ReconcileOrphanedWorkflowRunsInput): Promise<ReconcileOrphanedWorkflowRunsResult> => {
  const minAgeThreshold = new Date(now.getTime() - WORKFLOW_RUN_ORPHAN_MIN_AGE_MS);
  const maxAgeThreshold = new Date(now.getTime() - WORKFLOW_RUN_ORPHAN_MAX_AGE_MS);

  // Index-backed by @@index([status, createdAt]); oldest first so a backlog drains deterministically.
  // A run waiting behind its organization's cap has a job that checks it again at `nextAttemptAt`: the
  // query leaves it out until that check is overdue by the grace window, so a long line of waiting
  // runs can't fill the batch and hide a run whose job was really lost (spec 5.5).
  const orphans = await prisma.workflowRun.findMany({
    where: {
      status: "queued",
      isDryRun: false,
      createdAt: { lt: minAgeThreshold },
      OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lt: minAgeThreshold } }],
    },
    orderBy: { createdAt: "asc" },
    take: WORKFLOW_RUN_RECONCILE_BATCH_SIZE,
    select: {
      id: true,
      workflowId: true,
      workspaceId: true,
      createdAt: true,
      dispatchedAt: true,
      nextAttemptAt: true,
      // Only for the failure analytics and metrics below; the re-dispatch itself needs neither.
      triggerType: true,
      attempt: true,
    },
  });

  let redispatched = 0;
  let agedOutFailed = 0;
  let neverDispatched = 0;

  for (const orphan of orphans) {
    const runLogContext = {
      ...logContext,
      workflowRunId: orphan.id,
      workflowId: orphan.workflowId,
      workspaceId: orphan.workspaceId,
    };

    try {
      if (orphan.createdAt < maxAgeThreshold) {
        // Past the ceiling: never re-dispatch forever.
        if (await failAgedOutOrphan(orphan, now, runLogContext)) agedOutFailed += 1;
        continue;
      }

      await dispatch({
        workflowRunId: orphan.id,
        workflowId: orphan.workflowId,
        workspaceId: orphan.workspaceId,
      });
      redispatched += 1;

      if (orphan.dispatchedAt === null) {
        // Genuine producer orphan (dispatch never landed): count it, and record this first successful
        // hand-off as a durable DB fact. Already-dispatched-but-still-queued runs (dispatchedAt set) are
        // re-dispatched idempotently above but neither counted nor re-stamped — no churn on the marker.
        neverDispatched += 1;
        await markWorkflowRunDispatched(orphan.id, orphan.workspaceId, now, runLogContext);
      }
    } catch (error) {
      // Isolate per run: a single re-dispatch/mark failure must not abort the sweep; the next tick retries.
      logger.error(
        { ...runLogContext, err: loggableError(error) },
        "Failed to reconcile orphaned workflow run"
      );
    }
  }

  return { scanned: orphans.length, redispatched, agedOutFailed, neverDispatched };
};
