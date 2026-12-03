import "server-only";
import { randomUUID } from "node:crypto";
import { type CacheKey, ErrorCode } from "@formbricks/cache";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/lib/utils/loggable-error";
import { cache } from "./index";

/**
 * A Redis lock one holder at a time: `SET NX PX` with a token of the holder's own, given back with a
 * compare-and-delete. The TTL only covers a holder that died; a holder that runs past it can lose the lock
 * to the next one, so a caller picks a TTL above the longest its work can take.
 */

const LOCK_RETRY_INTERVAL_MS = 250;

/**
 * The last retry runs this far ahead of the deadline rather than on it, so a timer that fires a little late
 * still starts it inside the wait. A wait no longer than this gets one attempt.
 */
const LAST_ATTEMPT_LEAD_MS = 25;

/** Deletes the lock only while it still holds this holder's token, so an expired holder can't free the next. */
const RELEASE_SCRIPT = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
  end
  return 0
`;

export type TLockAcquisition =
  /** This caller holds the lock; `release` gives it back and never throws. */
  | { status: "acquired"; release: () => Promise<void> }
  /** Another caller held it for the whole wait. */
  | { status: "busy" }
  /** Redis did not answer, so no lock can be had either way. What that means is the caller's call. */
  | { status: "unavailable" };

/** What a failed release is logged as: `Could not release the <name>`, with `context` (ids only). */
type TLockLabel = { name: string; context: Record<string, string> };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const releaseLock = async (key: CacheKey, token: string, label: TLockLabel): Promise<void> => {
  try {
    await cache.runRedisOperation((redis) => redis.eval(RELEASE_SCRIPT, { keys: [key], arguments: [token] }));
  } catch (error) {
    // The TTL frees it anyway.
    logger.warn({ ...loggableError(error), ...label.context }, `Could not release the ${label.name}`);
  }
};

/** Take the lock at `key`, retrying until `waitMs` has passed. */
export const acquireLock = async (
  key: CacheKey,
  { ttlMs, waitMs = 0 }: { ttlMs: number; waitMs?: number },
  label: TLockLabel
): Promise<TLockAcquisition> => {
  const token = randomUUID();
  // Monotonic: a wall clock set back would stretch the wait.
  const deadline = performance.now() + waitMs;

  for (;;) {
    const result = await cache.tryLock(key, token, ttlMs);
    if (!result.ok) {
      // A `SET` that was sent but answered after the command deadline may still land, holding the lock until
      // its TTL with nobody to give it back. Commands on one connection run in order, and the client stays up
      // for a grace period after a deadline, so this delete queues behind that `SET` and frees it; when the
      // `SET` never landed it deletes nothing. Past the grace period the client is dropped and the TTL frees it.
      // A `SET` never sent (no connection) needs nothing.
      if (result.error.code === ErrorCode.RedisOperationError) await releaseLock(key, token, label);
      return { status: "unavailable" };
    }
    if (result.data) return { status: "acquired", release: () => releaseLock(key, token, label) };

    // Retries every interval, the last one just inside the wait; none starts once the wait is over.
    const remainingMs = deadline - performance.now();
    if (remainingMs <= LAST_ATTEMPT_LEAD_MS) return { status: "busy" };
    await sleep(Math.min(LOCK_RETRY_INTERVAL_MS, remainingMs - LAST_ATTEMPT_LEAD_MS));
    // A timer can fire late.
    if (performance.now() >= deadline) return { status: "busy" };
  }
};
