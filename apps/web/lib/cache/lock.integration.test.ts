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
      { ttlMs: 300, whenUnavailable: "refuse", keepAlive: { maxHoldMs: 1_200 } },
      LABEL
    );
    if (lock.status !== "acquired") throw new Error(`expected the lock, got ${lock.status}`);

    await sleep(700);
    expect(await valueAt(key)).not.toBeNull();
    await sleep(900);
    expect(await cache.exists(key)).toEqual({ ok: true, data: false });

    await lock.release();
  });

  test("renewal never extends another holder's lease", async () => {
    const key = freshKey();
    const lock = await acquireLock(
      key,
      { ttlMs: 300, whenUnavailable: "refuse", keepAlive: { maxHoldMs: 10_000 } },
      LABEL
    );
    if (lock.status !== "acquired") throw new Error(`expected the lock, got ${lock.status}`);
    // The next caller took the key; the 100 ms renewal comes before its 200 ms lease runs out.
    await cache.runRedisOperation((redis) => redis.set(key, "next-holder", { PX: 200 }));

    // Had the renewal reset it to 300 ms at 100 ms, it would still stand at 300 ms.
    await sleep(300);
    expect(await cache.exists(key)).toEqual({ ok: true, data: false });

    await lock.release();
  });
});
