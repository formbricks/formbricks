import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { WORKFLOW_RUN_ORPHAN_MAX_AGE_MS } from "./reconcile-constants";
import { WORKFLOW_RUN_WAITED_TOO_LONG_ERROR } from "./run-errors";
import {
  WORKFLOW_RUN_ADMISSION_TRANSACTION_TIMEOUT_MS,
  WORKFLOW_RUN_ADMISSION_TRANSACTION_WAIT_MS,
  getNextWaitDelayMs,
} from "./run-limits";
import { recordWorkflowRunFinished } from "./run-metrics";

/**
 * Run admission (ADR 0087): the check that gives a run its organization's slot or sends it back to wait.
 *
 * An organization may have `WORKFLOW_RUN_ORG_CONCURRENCY` things in progress at once: its real runs in
 * `running` plus its "Don't wait" HTTP requests that are being sent (a step row still `sending` that
 * its job stamped with `deliveryStartedAt`). Test runs execute inside the request and are not counted.
 * The count is read from Postgres and the slot taken in the same short transaction, under a lock per
 * organization, so a burst that arrives at once can't slip past the cap. Nothing is kept in Redis.
 */

const ORGANIZATION_SLOT_LOCK_PREFIX = "workflow-run-slots:";

/** Runs `work` in a transaction that holds the organization's slot lock, so a count and a claim agree. */
export const withOrganizationSlotLock = <T>(
  organizationId: string,
  work: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> =>
  prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ORGANIZATION_SLOT_LOCK_PREFIX + organizationId}))`;
      return work(tx);
    },
    {
      maxWait: WORKFLOW_RUN_ADMISSION_TRANSACTION_WAIT_MS,
      timeout: WORKFLOW_RUN_ADMISSION_TRANSACTION_TIMEOUT_MS,
    }
  );

/**
 * How many of the organization's slots are in use. Reads only runs in `running` and step rows still
 * sending, which together never exceed the instance's total concurrency, so no index of its own is
 * needed: both counts start from the `status` index of their table.
 */
export const countOrganizationSlotsInUse = async (
  tx: Prisma.TransactionClient,
  organizationId: string
): Promise<number> => {
  const [runs, requests] = await Promise.all([
    tx.workflowRun.count({
      where: { status: "running", isDryRun: false, workspace: { organizationId } },
    }),
    tx.workflowRunLog.count({
      where: {
        status: "running",
        stepType: "http_request",
        AND: [
          { output: { path: ["delivery"], equals: "sending" } },
          { output: { path: ["deliveryStartedAt"], not: Prisma.DbNull } },
        ],
        run: { isDryRun: false, workspace: { organizationId } },
      },
    }),
  ]);
  return runs + requests;
};

/** The organization a workspace belongs to; null when the workspace is gone. Never changes for a workspace. */
export const getWorkspaceOrganizationId = async (workspaceId: string): Promise<string | null> => {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { organizationId: true },
  });
  return workspace?.organizationId ?? null;
};

export type TWorkflowRunAdmission =
  /** The run holds a slot: claimed now (`queued → running`), or it already did (a retry, a hand-over). */
  | { kind: "admitted"; startedAt: Date }
  /** Over the cap: the run stays `queued` with its next check recorded; put its job back for `delayMs`. */
  | { kind: "wait"; delayMs: number; nextCheckAt: Date }
  /** It waited 24 hours behind the cap and has just been failed. */
  | { kind: "waited_too_long" }
  /** Not this delivery's to run: finished, claimed by another delivery, or gone. */
  | { kind: "not_claimable" };

/** The transaction's decision; a run it failed carries what its metrics need. */
type TAdmissionDecision =
  | Exclude<TWorkflowRunAdmission, { kind: "waited_too_long" }>
  | { kind: "waited_too_long"; failedRun: { triggerType: string; isDryRun: boolean } };

/**
 * Gives a run its organization's slot, or records that it waits. A run already `running` passes
 * whatever the count: it holds its slot through a retry and a hand-over to another server. A run over
 * the cap stays `queued` and records its next check in `nextAttemptAt`, which also says it waits behind
 * the cap (`queuedReason` in the API); its delay doubles from 5 seconds to a minute, read from the last
 * one (`nextAttemptAt - updatedAt`), so nothing else has to be stored. One that has waited 24 hours
 * since it was created fails with the error for a run that waited.
 */
export const admitWorkflowRun = async ({
  runId,
  workspaceId,
  attempt,
  now = new Date(),
  organizationConcurrency,
}: {
  runId: string;
  workspaceId: string;
  attempt: number;
  now?: Date;
  organizationConcurrency: number;
}): Promise<TWorkflowRunAdmission> => {
  const organizationId = await getWorkspaceOrganizationId(workspaceId);
  if (!organizationId) return { kind: "not_claimable" };

  const admission = await withOrganizationSlotLock(
    organizationId,
    async (tx): Promise<TAdmissionDecision> => {
      const run = await tx.workflowRun.findFirst({
        where: { id: runId, workspaceId },
        select: {
          status: true,
          startedAt: true,
          createdAt: true,
          nextAttemptAt: true,
          updatedAt: true,
          triggerType: true,
          isDryRun: true,
        },
      });
      if (run?.status === "running") return { kind: "admitted", startedAt: run.startedAt ?? now };
      if (run?.status !== "queued") return { kind: "not_claimable" };

      if ((await countOrganizationSlotsInUse(tx, organizationId)) < organizationConcurrency) {
        const claimed = await tx.workflowRun.updateMany({
          where: { id: runId, workspaceId, status: "queued" },
          data: { status: "running", startedAt: now, attempt, nextAttemptAt: null },
        });
        return claimed.count > 0 ? { kind: "admitted", startedAt: now } : { kind: "not_claimable" };
      }

      if (now.getTime() - run.createdAt.getTime() >= WORKFLOW_RUN_ORPHAN_MAX_AGE_MS) {
        const failed = await tx.workflowRun.updateMany({
          where: { id: runId, workspaceId, status: "queued" },
          data: {
            status: "failed",
            error: WORKFLOW_RUN_WAITED_TOO_LONG_ERROR,
            lastErrorAt: now,
            finishedAt: now,
          },
        });
        return failed.count > 0
          ? { kind: "waited_too_long", failedRun: { triggerType: run.triggerType, isDryRun: run.isDryRun } }
          : { kind: "not_claimable" };
      }

      const previousDelayMs = run.nextAttemptAt
        ? run.nextAttemptAt.getTime() - run.updatedAt.getTime()
        : null;
      const delayMs = getNextWaitDelayMs(previousDelayMs);
      const nextCheckAt = new Date(now.getTime() + delayMs);
      // `updatedAt` is set with it, so the next check reads this delay back from the two.
      await tx.workflowRun.updateMany({
        where: { id: runId, workspaceId, status: "queued" },
        data: { nextAttemptAt: nextCheckAt, updatedAt: now },
      });
      return { kind: "wait", delayMs, nextCheckAt };
    }
  );

  if (admission.kind === "waited_too_long") {
    // Counted once the transaction that failed it has committed. It never started: no duration.
    recordWorkflowRunFinished({ status: "failed", ...admission.failedRun, startedAt: null, finishedAt: now });
    return { kind: "waited_too_long" };
  }
  return admission;
};

export type THttpRequestDeliveryAdmission =
  /** The request holds a slot: its row is stamped with `deliveryStartedAt`; send it. */
  | { kind: "admitted" }
  /** Over the cap: the row stays sending without a slot; put the job back for `delayMs`. */
  | { kind: "wait"; delayMs: number }
  /** It waited 24 hours for a slot: fail its row without sending. */
  | { kind: "waited_too_long" }
  /** Another delivery already took it, or it is no longer sending: never send it twice. */
  | { kind: "not_claimable" };

/**
 * Gives a "Don't wait" HTTP request its organization's slot (ADR 0087): the same count as a run, and
 * the claim is the stamp the job already put on the row before it sends (`deliveryStartedAt`), now
 * taken under the organization's lock. Over the cap the step stays "sending" and its delay doubles
 * with the time it has waited since the run handed it off (`startedAt`), from 5 seconds to a minute;
 * after 24 hours it is not sent. The 10-minute rule of the repair job counts from the stamp, so a
 * request that only waited is never reported as possibly sent.
 */
export const admitHttpRequestDelivery = async ({
  runId,
  stepId,
  workspaceId,
  output,
  startedAt,
  now = new Date(),
  organizationConcurrency,
}: {
  runId: string;
  stepId: string;
  workspaceId: string;
  /** The row's output as the job read it; the stamp is added to it. */
  output: Record<string, unknown>;
  /** When the run handed the request off (the step row's `startedAt`). */
  startedAt: Date | null;
  now?: Date;
  organizationConcurrency: number;
}): Promise<THttpRequestDeliveryAdmission> => {
  const organizationId = await getWorkspaceOrganizationId(workspaceId);
  if (!organizationId) return { kind: "not_claimable" };

  const taken = await withOrganizationSlotLock(organizationId, async (tx) => {
    if ((await countOrganizationSlotsInUse(tx, organizationId)) >= organizationConcurrency) return null;
    // `#> '{deliveryStartedAt}' IS NULL` also matches the missing key: only one delivery takes the row.
    const claimed = await tx.workflowRunLog.updateMany({
      where: {
        runId,
        stepId,
        status: "running",
        run: { workspaceId },
        AND: [
          { output: { path: ["delivery"], equals: "sending" } },
          { output: { path: ["deliveryStartedAt"], equals: Prisma.DbNull } },
        ],
      },
      data: { output: { ...output, deliveryStartedAt: now.toISOString() } },
    });
    return claimed.count > 0;
  });
  if (taken === true) return { kind: "admitted" };
  if (taken === false) return { kind: "not_claimable" };

  const waitedMs = startedAt ? now.getTime() - startedAt.getTime() : 0;
  if (waitedMs >= WORKFLOW_RUN_ORPHAN_MAX_AGE_MS) return { kind: "waited_too_long" };
  return { kind: "wait", delayMs: getNextWaitDelayMs(waitedMs > 0 ? waitedMs : null) };
};
