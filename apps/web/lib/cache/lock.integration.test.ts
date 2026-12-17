import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { CacheKey } from "@formbricks/cache";
import { logger } from "@formbricks/logger";
import { cache } from "./index";
import { acquireLock } from "./lock";

/** `acquireLock` against the suite's Valkey: what its release deletes, and what it leaves. */

const LABEL = { name: "test lock", context: { test: "lock.integration" } };
const keys: CacheKey[] = [];

const freshKey = (): CacheKey => {
  const key = `fb:test:lock:${randomUUID()}` as CacheKey;
  keys.push(key);
  return key;
};

const valueAt = (key: CacheKey) => cache.runRedisOperation((redis) => redis.get(key));
/** When Valkey will expire the key, in Unix ms: -2 once it is gone. Read off Valkey, so no sleep window decides it. */
const expiresAt = (key: CacheKey): Promise<number> =>
  cache.runRedisOperation((redis) => redis.pExpireTime(key));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls `read` every 50 ms until `done` holds of what it returns, or `timeoutMs` passes; returns the last read. */
const pollUntil = async <T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs: number
): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await sleep(50);
    value = await read();
  }
  return value;
};

const acquired = async (key: CacheKey) => {
  const lock = await acquireLock(key, { ttlMs: 60_000, whenUnavailable: "refuse" }, LABEL);
  if (lock.status !== "acquired") throw new Error(`expected the lock, got ${lock.status}`);
  return lock;
};

afterEach(async () => {
  await cache.del(keys.splice(0));
});

describe("acquireLock against Valkey", () => {
  test("release deletes the lock its holder took", async () => {
    const key = freshKey();
    const lock = await acquired(key);
    expect(await valueAt(key)).not.toBeNull();

    await lock.release();

    expect(await cache.exists(key)).toEqual({ ok: true, data: false });
  });

  test("a second caller finds the lock busy while it is held, and takes it once released", async () => {
    const key = freshKey();
    const first = await acquired(key);

    expect(await acquireLock(key, { ttlMs: 60_000, whenUnavailable: "refuse" }, LABEL)).toEqual({
      status: "busy",
    });
    await first.release();
    expect((await acquireLock(key, { ttlMs: 60_000, whenUnavailable: "refuse" }, LABEL)).status).toBe(
      "acquired"
    );
  });

  test("release leaves the lock alone once another holder has it, as after an expiry", async () => {
    const key = freshKey();
    const expired = await acquired(key);
    // The first holder's TTL ran out and the next caller took the key under its own token.
    await cache.runRedisOperation((redis) =>
      redis.set(key, "next-holder", { expiration: { type: "PX", value: 60_000 } })
    );

    await expired.release();

    expect(await valueAt(key)).toBe("next-holder");
  });

  test("a kept-alive lease is renewed past its TTL, and never past the maximum hold", async () => {
    const key = freshKey();
    const lock = await acquireLock(
      key,
      { ttlMs: 1_500, whenUnavailable: "refuse", keepAlive: { maxHoldMs: 3_100 } },
      LABEL
    );
    if (lock.status !== "acquired") throw new Error(`expected the lock, got ${lock.status}`);
    const firstExpiry = await expiresAt(key);
    // When Valkey took the lock, on Valkey's own clock: this process's clock can drift from it (a Docker VM's does).
    const acquiredAt = firstExpiry - 1_500;

    // Each acknowledged renewal moves the expiry Valkey holds; the latest one seen is where the lease ends.
    let latestExpiry = firstExpiry;
    await pollUntil(
      () => expiresAt(key),
      (expiry) => {
        if (expiry > latestExpiry) latestExpiry = expiry;
        return expiry === -2;
      },
      8_000
    );

    expect(latestExpiry).toBeGreaterThan(firstExpiry);
    // The last renewal, at about 2 s with 1.1 s of the hold left, ends the lease at the 3.1 s maximum hold, not a
    // TTL past it (3.5 s). The slack covers the round trips after Valkey took the lock: its reply, and the last renewal's request.
    expect(latestExpiry).toBeLessThanOrEqual(acquiredAt + 3_100 + 250);
    expect(await expiresAt(key)).toBe(-2);

    await lock.release();
  }, 15_000);

  test("renewal never extends another holder's lease", async () => {
    const lostLease = vi.spyOn(logger, "error");
    const key = freshKey();
    const lock = await acquireLock(
      key,
      { ttlMs: 1_500, whenUnavailable: "refuse", keepAlive: { maxHoldMs: 10_000 } },
      LABEL
    );
    if (lock.status !== "acquired") throw new Error(`expected the lock, got ${lock.status}`);
    try {
      // The next caller took the key, with a lease that outlasts every renewal this test waits for.
      await cache.runRedisOperation((redis) =>
        redis.set(key, "next-holder", { expiration: { type: "PX", value: 60_000 } })
      );
      const nextExpiry = await expiresAt(key);

      // The old holder's renewal finds the key taken and says so; one that reset it would move its expiry.
      await pollUntil(
        async () => ({ logged: lostLease.mock.calls.length > 0, expiry: await expiresAt(key) }),
        ({ logged, expiry }) => logged || expiry !== nextExpiry,
        5_000
      );

      expect(lostLease).toHaveBeenCalledWith(LABEL.context, "Lost the test lock while its holder still ran");
      expect(await expiresAt(key)).toBe(nextExpiry);
      expect(await valueAt(key)).toBe("next-holder");
    } finally {
      lostLease.mockRestore();
      await lock.release();
    }
  }, 10_000);
});
