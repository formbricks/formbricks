import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type CacheKey, createCacheKey } from "@formbricks/cache";
import { cache } from "@/lib/cache";
import { createAuditIdentifier, shouldLogAuthFailure } from "./utils";

/**
 * `shouldLogAuthFailure` against the suite's Valkey (ENG-7597). The unit tests mock the transaction's
 * replies, so they can't catch a command read in the wrong order; these run the real commands.
 *
 * Only `Date` is faked, so each failure gets a chosen timestamp while the Redis client keeps its real
 * timers. Every test starts 1 s into a fresh 5-minute bucket, so all its failures share one key.
 */

const RATE_LIMIT_WINDOW = 5 * 60 * 1000;
const keys: CacheKey[] = [];

let bucketStart: number;
let identifier: string;

const failureAt = (secondsIntoBucket: number) => {
  vi.setSystemTime(bucketStart + secondsIntoBucket * 1000);
  return shouldLogAuthFailure(identifier, false);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  bucketStart = (Math.floor(Date.now() / RATE_LIMIT_WINDOW) + 1) * RATE_LIMIT_WINDOW;
  identifier = `${randomUUID()}@example.com`;
  keys.push(
    createCacheKey.rateLimit.core("auth", createAuditIdentifier(identifier, "ratelimit"), bucketStart)
  );
});

afterEach(async () => {
  vi.useRealTimers();
  await cache.del(keys.splice(0));
});

describe("shouldLogAuthFailure against Valkey", () => {
  test("logs the first four failures in a bucket", async () => {
    expect([await failureAt(1), await failureAt(2), await failureAt(3), await failureAt(4)]).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  test("logs a failure that comes more than a minute after the previous one", async () => {
    for (const second of [1, 2, 3, 4]) await failureAt(second);

    expect(await failureAt(154)).toBe(true);
  });

  test("skips a failure that comes within a minute of the previous one", async () => {
    for (const second of [1, 2, 3, 4]) await failureAt(second);

    expect(await failureAt(30)).toBe(false);
    // The gap is measured from the previous failure, not from the last logged one.
    expect(await failureAt(85)).toBe(false);
    expect(await failureAt(146)).toBe(true);
  });
});
