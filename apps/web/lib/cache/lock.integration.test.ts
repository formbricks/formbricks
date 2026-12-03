import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, test } from "vitest";
import type { CacheKey } from "@formbricks/cache";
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
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
    await cache.runRedisOperation((redis) => redis.set(key, "next-holder", { PX: 60_000 }));

    await expired.release();

    expect(await valueAt(key)).toBe("next-holder");
  });

  test("a kept-alive lease outlives its TTL while held, and ends at the maximum hold", async () => {
    const key = freshKey();
    const lock = await acquireLock(
      key,
      { ttlMs: 1_500, whenUnavailable: "refuse", keepAlive: { maxHoldMs: 4_000 } },
      LABEL
    );
    if (lock.status !== "acquired") throw new Error(`expected the lock, got ${lock.status}`);

    // Renewals every 500 ms: a stalled event loop has a second to spare before the lease could lapse.
    await sleep(2_500);
    expect(await valueAt(key)).not.toBeNull();
    // The last renewal ends the lease at the 4 s maximum hold.
    await sleep(2_100);
    expect(await cache.exists(key)).toEqual({ ok: true, data: false });

    await lock.release();
  }, 10_000);

  test("renewal never extends another holder's lease", async () => {
    const key = freshKey();
    const lock = await acquireLock(
      key,
      { ttlMs: 1_500, whenUnavailable: "refuse", keepAlive: { maxHoldMs: 10_000 } },
      LABEL
    );
    if (lock.status !== "acquired") throw new Error(`expected the lock, got ${lock.status}`);
    // The next caller took the key; the 500 ms renewal comes before its 1 s lease runs out.
    await cache.runRedisOperation((redis) => redis.set(key, "next-holder", { PX: 1_000 }));

    // Had the renewal reset it to 1.5 s at 500 ms, it would still stand at 1.5 s.
    await sleep(1_500);
    expect(await cache.exists(key)).toEqual({ ok: true, data: false });

    await lock.release();
  });
});
