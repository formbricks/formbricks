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

const acquired = async (key: CacheKey) => {
  const lock = await acquireLock(key, { ttlMs: 60_000 }, LABEL);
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

    expect(await acquireLock(key, { ttlMs: 60_000 }, LABEL)).toEqual({ status: "busy" });
    await first.release();
    expect((await acquireLock(key, { ttlMs: 60_000 }, LABEL)).status).toBe("acquired");
  });

  test("release leaves the lock alone once another holder has it, as after an expiry", async () => {
    const key = freshKey();
    const expired = await acquired(key);
    // The first holder's TTL ran out and the next caller took the key under its own token.
    await cache.runRedisOperation((redis) => redis.set(key, "next-holder", { PX: 60_000 }));

    await expired.release();

    expect(await valueAt(key)).toBe("next-holder");
  });
});
