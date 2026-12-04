import "server-only";
import { createCacheKey } from "@formbricks/cache";
import { logger } from "@formbricks/logger";
import type { TRequestContext } from "@/app/api/internal/lib/types";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { problemConflict, problemServiceUnavailable, problemUnauthorized } from "@/app/api/v3/lib/response";
import { type TLockAcquisition, acquireLock } from "@/lib/cache/lock";

/**
 * How long the lock holds if its holder never gives it back (a crashed request). Above the slowest
 * operation: a confirmation or a removal runs Better Auth's verify and its writes, then at most three
 * transactions of the app client's 20-second budget (`APP_TRANSACTION_TIMEOUT_MS`: the flag repair, the
 * old-column cleanup, the session sweep), plus a password hash and a few single queries. Released in a
 * `finally` as soon as the operation ends, so the TTL is only the crash bound; a live holder renews it.
 */
export const TWO_FACTOR_OPERATION_LOCK_TTL_MS = 2 * 60 * 1000;

/**
 * The longest a holder keeps renewing the lock. Better Auth's writes inside an operation can't be fenced
 * or stopped, so an operation slower than the TTL keeps the lock by renewing it; one hung past this
 * maximum lets it go, so a hung request can't lock the user out of 2FA changes for good. A lease lost
 * while its holder still runs is logged by user id.
 */
export const TWO_FACTOR_OPERATION_LOCK_MAX_HOLD_MS = 5 * 60 * 1000;

/**
 * How long a request waits for another 2FA change of the same user to finish. Long enough for a
 * double-click's second request to wait out the first (which then answers from the state the first left),
 * short enough to answer before a proxy gives up.
 */
export const TWO_FACTOR_OPERATION_LOCK_WAIT_MS = 10 * 1000;

/**
 * The user's 2FA operation lock: what serializes every change to their 2FA, the settings routes' and the
 * sign-in repair's (`repairStuckTwoFactorAfterHandler`).
 */
export const acquireTwoFactorOperationLock = (userId: string): Promise<TLockAcquisition> =>
  acquireLock(
    createCacheKey.twoFactor.operationLock(userId),
    {
      ttlMs: TWO_FACTOR_OPERATION_LOCK_TTL_MS,
      waitMs: TWO_FACTOR_OPERATION_LOCK_WAIT_MS,
      // Neither the routes nor the sign-in repair change anything without the lock.
      whenUnavailable: "refuse",
      keepAlive: { maxHoldMs: TWO_FACTOR_OPERATION_LOCK_MAX_HOLD_MS },
    },
    { name: "two-factor operation lock", context: { userId } }
  );

const changeInProgress = ({ requestId, instance }: TRequestContext): Response =>
  problemConflict(
    requestId,
    "Another two-factor change on this account is still running. Try again in a moment.",
    instance,
    { code: "two_factor_change_in_progress" }
  );

const lockUnavailable = ({ requestId, instance }: TRequestContext): Response =>
  problemServiceUnavailable(
    requestId,
    "Two-factor authentication can't be changed right now. Try again in a moment.",
    instance
  );

/**
 * Runs one whole 2FA operation (starting a setup, confirming it, turning 2FA off) holding the user's lock,
 * Better Auth's writes included, so two of them never interleave while the lease is held (ENG-7727). The
 * lease is renewed up to `TWO_FACTOR_OPERATION_LOCK_MAX_HOLD_MS`; an operation still running after it lost
 * the lease (Redis lost it, or it ran past the maximum) can interleave with the next holder, and that loss
 * is logged. Within the lease, a start-over can't replace the
 * secret a confirmation is verifying, and a removal can't delete the row between a confirmation's verify
 * and its flag write, which would leave 2FA on with no factor behind it. `operation` reads the account
 * itself, inside the lock, so it decides from what the previous operation left.
 *
 * Fails closed: without Redis no change runs (503), since an unserialized change is the lockout this
 * prevents. In a full outage the routes' rate limiter, which also fails closed, refuses first (429); this
 * covers Redis failing between the two. Sign-in takes this lock only to repair a stuck turn-on
 * (`repairStuckTwoFactorAfterHandler`); it needs Redis for Better Auth's session storage anyway, so an
 * outage stops it too until Redis is back. Nothing is left half-changed either way. A request that waited `TWO_FACTOR_OPERATION_LOCK_WAIT_MS` for another change gets 409.
 */
export const withTwoFactorOperationLock = async (
  context: TRequestContext,
  operation: () => Promise<Response>
): Promise<Response> => {
  const actor = getV3AuthorizationActor(context.authentication);
  if (actor?.type !== "user")
    return problemUnauthorized(context.requestId, "Session required", context.instance);
  const userId = actor.id;

  const lock = await acquireTwoFactorOperationLock(userId);
  if (lock.status === "unavailable") {
    logger.error({ userId }, "Two-factor operation lock unavailable; refusing the change");
    return lockUnavailable(context);
  }
  if (lock.status === "busy") return changeInProgress(context);

  try {
    return await operation();
  } finally {
    await lock.release();
  }
};
