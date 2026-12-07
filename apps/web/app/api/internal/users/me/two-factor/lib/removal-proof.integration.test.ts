import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, test } from "vitest";
import { createCacheKey } from "@formbricks/cache";
import { cache } from "@/lib/cache";
import { TWO_FACTOR_REMOVAL_PROOF_TTL_MS, keepRemovalProof, takeRemovalProof } from "./removal-proof";

/** The removal proof against the suite's Valkey: kept with its lifetime, taken once, and only by its digest. */

const userIds: string[] = [];
const freshUser = (): string => {
  const userId = `user-${randomUUID()}`;
  userIds.push(userId);
  return userId;
};

afterEach(async () => {
  await cache.del(userIds.splice(0).map((userId) => createCacheKey.twoFactor.removalProof(userId)));
});

describe("removal proof against Valkey", () => {
  test("is kept for its lifetime and taken once, by its own digest only", async () => {
    const userId = freshUser();
    const key = createCacheKey.twoFactor.removalProof(userId);

    await keepRemovalProof(userId, "digest");
    const ttl = await cache.runRedisOperation((redis) => redis.pTTL(key));
    expect(ttl).toBeGreaterThan(TWO_FACTOR_REMOVAL_PROOF_TTL_MS - 5_000);
    expect(ttl).toBeLessThanOrEqual(TWO_FACTOR_REMOVAL_PROOF_TTL_MS);

    expect(await takeRemovalProof(userId, "another-digest")).toBe(false);
    expect(await cache.runRedisOperation((redis) => redis.get(key))).toBe("digest");

    expect(await takeRemovalProof(userId, "digest")).toBe(true);
    expect(await takeRemovalProof(userId, "digest")).toBe(false);
    expect(await cache.exists(key)).toEqual({ ok: true, data: false });
  });
});
