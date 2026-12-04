import "server-only";
import { randomUUID } from "node:crypto";
import { type CacheKey, ErrorCode } from "@formbricks/cache";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/lib/utils/loggable-error";
import { cache } from "./index";

/**
 * A Redis lock one holder at a time: `SET NX PX` with a token of the holder's own, given back with a
 * compare-and-delete. The TTL only covers a holder that died; a holder that runs past it can lose the lock
 * to the next one, so a caller either picks a TTL above the longest its work can take or keeps the lease
 * alive while it runs (`keepAlive`).
 */

const LOCK_RETRY_INTERVAL_MS = 250;

/** A kept-alive lease is renewed this many times per TTL, so one failed renewal still leaves time for the next. */
const RENEWALS_PER_TTL = 3;

/** Deletes the lock only while it still holds this holder's token, so an expired holder can't free the next. */
const RELEASE_SCRIPT = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
  end
  return 0
`;

/** Resets the lock's TTL only while it still holds this holder's token, so a holder never extends the next's. */
const RENEW_SCRIPT = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('PEXPIRE', KEYS[1], ARGV[2])
  end
  return 0
`;

export type TLockAcquisition =
  /** This caller holds the lock; `release` gives it back (and stops any renewal) and never throws. */
  | { status: "acquired"; release: () => Promise<void> }
  /** Another caller held it for the whole wait. */
  | { status: "busy" }
  /** Redis did not answer, so no lock can be had either way. What that means is the caller's call. */
  | { status: "unavailable" };

export type TLockOptions = {
  ttlMs: number;
  waitMs?: number;
  /**
   * What the caller does on `unavailable`. A `SET` sent but answered after the command deadline may still
   * have landed, holding the lock under this caller's token with nobody to give it back:
   *
   * - `refuse`: the caller runs nothing, so that `SET` is freed at once rather than locking others out
   *   until its TTL.
   * - `runUnlocked`: the caller runs its work anyway, so that `SET` stays until its TTL: it is the only
   *   thing keeping the next holder from running beside that work.
   */
  whenUnavailable: "refuse" | "runUnlocked";
  /**
   * Renew the lease while it is held, every `ttlMs / 3`, so work that outlives the TTL keeps the lock.
   * Renewal stops at release, when the lease is found lost (logged as an error), and `maxHoldMs` after the
   * lock was taken: the lease never outlives that, so a hung holder can't keep the lock forever. Pick a
   * `maxHoldMs` above `ttlMs`.
   */
  keepAlive?: { maxHoldMs: number };
};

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

/**
 * Renews the lease under `token` until the returned stop is called, the lease is lost, or a renewal to
 * `maxHoldMs` is acknowledged (or that time has passed). The holder's work can't be stopped from here, so
 * a lost lease is logged: the next holder may then run beside it.
 */
const keepLeaseAlive = (
  key: CacheKey,
  token: string,
  { ttlMs, maxHoldMs }: { ttlMs: number; maxHoldMs: number },
  label: TLockLabel
): (() => void) => {
  // Monotonic, as the wait is.
  const holdDeadline = performance.now() + maxHoldMs;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const renew = async (): Promise<void> => {
    if (stopped) return;
    const remainingMs = Math.floor(holdDeadline - performance.now());
    if (remainingMs <= 0) {
      logger.warn(label.context, `Stopped renewing the ${label.name}: held for its maximum`);
      return;
    }
    // The last renewal ends the lease at the maximum hold, not a TTL past it.
    const isLast = remainingMs <= ttlMs;
    try {
      const renewed = await cache.runRedisOperation((redis) =>
        redis.eval(RENEW_SCRIPT, { keys: [key], arguments: [token, String(isLast ? remainingMs : ttlMs)] })
      );
      if (stopped) return;
      if (renewed !== 1) {
        logger.error(label.context, `Lost the ${label.name} while its holder still ran`);
        return;
      }
    } catch (error) {
      if (stopped) return;
      // The lease may still stand: try again before its TTL runs out. A failed last renewal is retried
      // too, each time only to the maximum hold, so one blip doesn't end the lease early.
      logger.warn({ ...loggableError(error), ...label.context }, `Could not renew the ${label.name}`);
      schedule();
      return;
    }
    if (isLast) {
      logger.warn(label.context, `Stopped renewing the ${label.name}: held for its maximum`);
      return;
    }
    schedule();
  };

  const schedule = () => {
    timer = setTimeout(() => void renew(), ttlMs / RENEWALS_PER_TTL);
    // A renewal never keeps the process up on its own.
    timer.unref?.();
  };

  schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
};

/** The acquisition a holder gets: renewing its lease when asked to, until it gives the lock back. */
const heldLock = (
  key: CacheKey,
  token: string,
  { ttlMs, keepAlive }: Pick<TLockOptions, "ttlMs" | "keepAlive">,
  label: TLockLabel
): TLockAcquisition => {
  const stopRenewing = keepAlive
    ? keepLeaseAlive(key, token, { ttlMs, maxHoldMs: keepAlive.maxHoldMs }, label)
    : () => undefined;
  return {
    status: "acquired",
    release: async () => {
      stopRenewing();
      await releaseLock(key, token, label);
    },
  };
};

/**
 * The answer when Redis didn't take the `SET`. For a caller that refuses, it frees a `SET` that was sent
 * but may have landed after the command deadline: commands on one connection run in order, and the client
 * stays up for a grace period after a deadline, so this delete queues behind a late `SET` and frees it;
 * when the `SET` never landed it deletes nothing. Past the grace period the client is dropped and the TTL
 * frees it. A `SET` never sent (no connection) needs nothing.
 */
const unavailable = async (
  key: CacheKey,
  token: string,
  errorCode: string,
  whenUnavailable: TLockOptions["whenUnavailable"],
  label: TLockLabel
): Promise<TLockAcquisition> => {
  if (whenUnavailable === "refuse" && errorCode === ErrorCode.RedisOperationError) {
    await releaseLock(key, token, label);
  }
  return { status: "unavailable" };
};

/** Take the lock at `key`, retrying until `waitMs` has passed. */
export const acquireLock = async (
  key: CacheKey,
  { ttlMs, waitMs = 0, whenUnavailable, keepAlive }: TLockOptions,
  label: TLockLabel
): Promise<TLockAcquisition> => {
  const token = randomUUID();
  // Monotonic: a wall clock set back would stretch the wait.
  const deadline = performance.now() + waitMs;

  for (;;) {
    const result = await cache.tryLock(key, token, ttlMs);
    if (!result.ok) return await unavailable(key, token, result.error.code, whenUnavailable, label);
    if (result.data) return heldLock(key, token, { ttlMs, keepAlive }, label);

    // Retries every interval, and once more at the deadline, so a holder that lets go just before the
    // wait ends is still waited out. No wait means one attempt.
    const remainingMs = deadline - performance.now();
    if (remainingMs <= 0) return { status: "busy" };
    const isDeadlineAttempt = remainingMs <= LOCK_RETRY_INTERVAL_MS;
    await sleep(isDeadlineAttempt ? remainingMs : LOCK_RETRY_INTERVAL_MS);
    // An interval retry whose timer fired past the wait (a stalled event loop) starts nothing; the one
    // aimed at the deadline runs once its timer fires, as any timer fires a little late.
    if (!isDeadlineAttempt && performance.now() >= deadline) return { status: "busy" };
  }
};
