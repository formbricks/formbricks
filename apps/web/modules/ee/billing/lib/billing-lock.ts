import "server-only";
import { createCacheKey } from "@formbricks/cache";
import { logger } from "@formbricks/logger";
import { type TLockAcquisition, acquireLock } from "@/lib/cache/lock";

/**
 * One lock per organization around what writes its billing from Stripe, so two syncs can't interleave and
 * write an older Stripe snapshot last, and two plan changes can't race each other or a sync. It is the
 * read-through's single-flight `billingSyncLock` (a Redis `SET NX PX`). Exactly these hold it:
 *
 * - the read-through refresh (`getOrganizationBillingWithReadThroughSync`), which skips the refresh when busy;
 * - `syncOrganizationBillingFromStripeExclusively`: the `plan-waits` and `payment-method-waits` polls (which
 *   read the stored snapshot when busy) and the Stripe webhook's sync (which waits
 *   `BILLING_WEBHOOK_SYNC_LOCK_WAIT_MS`, then syncs anyway);
 * - `runHoldingBillingLock` in the internal billing routes: `plan-changes`, `pending-plan-change`,
 *   `setup-checkout-upgrades`, `pro-trials`, `hobby-subscriptions` and `stripe-setups` (409 when busy).
 *
 * `checkout-sessions` and `setup-checkout-sessions` don't take it: their Stripe writes carry the intent's
 * idempotency key instead. `payment-issues` takes neither.
 *
 * Each holder writes its own token and gives the lock back when done; the TTL only covers a holder that
 * died. A holder that runs past its TTL can lose the lock to the next one, which then runs beside it, as
 * the read-through always could.
 */

/** A sync: a few Stripe reads and one write. The read-through's lock TTL. */
export const BILLING_SYNC_LOCK_TTL_MS = 30 * 1000;

/** A plan change: several Stripe writes, then a sync. */
export const BILLING_CHANGE_LOCK_TTL_MS = 2 * 60 * 1000;

/**
 * How long a plan change waits for the lock before answering that one is already running: long enough to
 * outlast a read-through refresh that a page render started a moment earlier.
 */
export const BILLING_CHANGE_LOCK_WAIT_MS = 10 * 1000;

/**
 * How long the Stripe webhook's sync waits for the lock before syncing without it: enough to outlast a
 * read-through refresh or a poll's sync, short enough that the delivery still answers fast.
 */
export const BILLING_WEBHOOK_SYNC_LOCK_WAIT_MS = 5 * 1000;

export type TBillingLockAcquisition = TLockAcquisition;

/**
 * Take the organization's billing lock, retrying until `waitMs` has passed. The syncs and plan changes run
 * on `unavailable` anyway, so a `SET` Redis applied after the command deadline stays until its TTL
 * (`runUnlocked`): freeing it would let the next sync run beside that one and write an older snapshot last.
 * The cost is that such a `SET` holds the lock for up to `BILLING_SYNC_LOCK_TTL_MS` with no holder to give
 * it back: until then a waiting caller takes its `busy` path, and the background refresh serves its cached
 * snapshot.
 */
export const acquireOrganizationBillingLock = (
  organizationId: string,
  options: { ttlMs: number; waitMs?: number }
): Promise<TBillingLockAcquisition> =>
  acquireLock(
    createCacheKey.organization.billingSyncLock(organizationId),
    { ...options, whenUnavailable: "runUnlocked" },
    { name: "organization billing lock", context: { organizationId } }
  );

/**
 * Run `work` holding the organization's billing lock. `{ ran: false }` when another holder kept it for the
 * whole wait. Without Redis it runs unlocked rather than not at all, as the throughput limits do
 * (docs/adr/0016-abuse-limits-fail-closed.md): a Redis blip must not stop every plan change. It logs that
 * it did.
 */
export const withOrganizationBillingLock = async <T>(
  organizationId: string,
  work: () => Promise<T>,
  options: { ttlMs: number; waitMs?: number }
): Promise<{ ran: true; value: T } | { ran: false }> => {
  const lock = await acquireOrganizationBillingLock(organizationId, options);
  if (lock.status === "busy") return { ran: false };
  if (lock.status === "unavailable") {
    logger.warn({ organizationId }, "Organization billing lock unavailable; running without it");
    return { ran: true, value: await work() };
  }

  try {
    return { ran: true, value: await work() };
  } finally {
    await lock.release();
  }
};
