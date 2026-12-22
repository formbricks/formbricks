import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { CacheService } from "./service";
import type { RedisClient } from "./types/client";
import type { CacheKey } from "./types/keys";

// Mock logger
vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}));

interface MockRedisClient {
  get: ReturnType<typeof vi.fn>;
  setEx: ReturnType<typeof vi.fn>;
  del: ReturnType<typeof vi.fn>;
  exists: ReturnType<typeof vi.fn>;
  ping: ReturnType<typeof vi.fn>;
  isReady: boolean;
  isOpen: boolean;
}

describe("CacheService", () => {
  let mockRedis: MockRedisClient;
  let cacheService: CacheService;

  beforeEach(() => {
    mockRedis = {
      get: vi.fn(),
      setEx: vi.fn(),
      del: vi.fn(),
      exists: vi.fn(),
      ping: vi.fn().mockResolvedValue("PONG"),
      isReady: true,
      isOpen: true,
    };
    cacheService = new CacheService(mockRedis as unknown as RedisClient);
  });

  describe("getRedisClient", () => {
    test("should return the Redis client instance when ready", () => {
      const result = cacheService.getRedisClient();

      expect(result).toBe(mockRedis);
    });

    test("should return null when Redis is not ready", () => {
      mockRedis.isReady = false;

      const result = cacheService.getRedisClient();

      expect(result).toBeNull();
    });

    test("should return null when Redis is not open", () => {
      mockRedis.isOpen = false;

      const result = cacheService.getRedisClient();

      expect(result).toBeNull();
    });
  });

  describe("isRedisAvailable", () => {
    test("should return true when Redis is ready, open, and ping succeeds", async () => {
      mockRedis.ping.mockResolvedValue("PONG");

      const result = await cacheService.isRedisAvailable();

      expect(result).toBe(true);
      expect(mockRedis.ping).toHaveBeenCalledOnce();
    });

    test("should return false when Redis is not ready", async () => {
      mockRedis.isReady = false;
      mockRedis.ping.mockResolvedValue("PONG");

      const result = await cacheService.isRedisAvailable();

      expect(result).toBe(false);
      expect(mockRedis.ping).not.toHaveBeenCalled();
    });

    test("should return false when Redis is not open", async () => {
      mockRedis.isOpen = false;
      mockRedis.ping.mockResolvedValue("PONG");

      const result = await cacheService.isRedisAvailable();

      expect(result).toBe(false);
      expect(mockRedis.ping).not.toHaveBeenCalled();
    });

    test("should return false when Redis ping fails", async () => {
      mockRedis.ping.mockRejectedValue(new Error("Connection lost"));

      const result = await cacheService.isRedisAvailable();

      expect(result).toBe(false);
      expect(mockRedis.ping).toHaveBeenCalledOnce();
      expect(logger.debug).toHaveBeenCalledWith(
        { error: expect.any(Error) }, // eslint-disable-line @typescript-eslint/no-unsafe-assignment -- Testing error handling with any Error type
        "Redis ping failed during availability check"
      );
    });

    test("should return false when ping times out", async () => {
      // Mock ping to hang indefinitely
      const hangingPromise = new Promise(() => {
        // This promise never resolves to simulate timeout
      });
      mockRedis.ping.mockReturnValue(hangingPromise);

      const result = await cacheService.isRedisAvailable();

      expect(result).toBe(false);
      expect(mockRedis.ping).toHaveBeenCalledOnce();
    });

    test("should handle different ping responses correctly", async () => {
      // Test with standard PONG response
      mockRedis.ping.mockResolvedValue("PONG");
      let result = await cacheService.isRedisAvailable();
      expect(result).toBe(true);

      // Test with custom ping message
      mockRedis.ping.mockResolvedValue("custom-message");
      result = await cacheService.isRedisAvailable();
      expect(result).toBe(true);

      // Test with empty response (still success if no error thrown)
      mockRedis.ping.mockResolvedValue("");
      result = await cacheService.isRedisAvailable();
      expect(result).toBe(true);
    });

    test("should be async and return Promise<boolean>", async () => {
      mockRedis.ping.mockResolvedValue("PONG");

      const result = cacheService.isRedisAvailable();

      expect(result).toBeInstanceOf(Promise);
      expect(await result).toBe(true);
    });
  });

  describe("withCache", () => {
    test("should return cached value when available", async () => {
      const key = "test:key" as CacheKey;
      const cachedValue = { data: "cached" };
      const fn = vi.fn().mockResolvedValue({ data: "fresh" });

      mockRedis.get.mockResolvedValue(JSON.stringify(cachedValue));

      const result = await cacheService.withCache(fn, key, 60000);

      expect(result).toEqual(cachedValue);
      expect(fn).not.toHaveBeenCalled();
    });

    test("should compute and cache value when cache miss", async () => {
      const key = "test:key" as CacheKey;
      const freshValue = { data: "fresh" };
      const fn = vi.fn().mockResolvedValue(freshValue);

      mockRedis.get.mockResolvedValue(null);
      mockRedis.exists.mockResolvedValue(0); // Key doesn't exist

      const result = await cacheService.withCache(fn, key, 60000);

      expect(result).toEqual(freshValue);
      expect(fn).toHaveBeenCalledOnce();
      expect(mockRedis.setEx).toHaveBeenCalledWith(key, 60, JSON.stringify(freshValue));
    });

    test("should return fresh value when cache operation fails", async () => {
      const key = "test:key" as CacheKey;
      const freshValue = { data: "fresh" };
      const fn = vi.fn().mockResolvedValue(freshValue);

      mockRedis.get.mockRejectedValue(new Error("Redis connection failed"));

      const result = await cacheService.withCache(fn, key, 60000);

      expect(result).toEqual(freshValue);
      expect(fn).toHaveBeenCalledOnce();
    });

    test("should treat stringified null as a cache miss and re-execute fn", async () => {
      const key = "test:key" as CacheKey;
      const freshValue = { data: "fresh" };
      const fn = vi.fn().mockResolvedValue(freshValue);

      // Bare JSON null is a miss for non-null cache-aside calls.
      mockRedis.get.mockResolvedValue("null");

      const result = await cacheService.withCache(fn, key, 60000);

      expect(result).toEqual(freshValue);
      expect(fn).toHaveBeenCalledOnce();
      expect(mockRedis.setEx).toHaveBeenCalledWith(key, 60, JSON.stringify(freshValue));
    });

    test("should not surface stale null under the original GET/EXISTS race window", async () => {
      // Simulates the removed GET/EXISTS race from ENG-1047.
      const key = "test:key" as CacheKey;
      const freshValue = { data: "fresh-from-fn" };
      const fn = vi.fn().mockResolvedValue(freshValue);

      mockRedis.get.mockResolvedValue(null);
      mockRedis.exists.mockResolvedValue(1);

      const result = await cacheService.withCache(fn, key, 60000);

      expect(result).toEqual(freshValue);
      expect(fn).toHaveBeenCalledOnce();
      expect(mockRedis.exists).not.toHaveBeenCalled();
    });

    test("should not persist null returned via type erasure (no recompute stampede)", async () => {
      // withCache<T> is constrained to NonNullable<unknown>, but a caller can
      // still bypass that through unknown/any plumbing or an erased generic.
      // If null were written, the read path would treat it as a perpetual miss,
      // re-running fn() and rewriting "null" on every request for a hot key.
      const key = "test:key" as CacheKey;
      const fn = vi.fn().mockResolvedValue(null);

      mockRedis.get.mockResolvedValue(null); // cache miss

      const result = await cacheService.withCache(fn, key, 60000);

      expect(result).toBeNull();
      expect(fn).toHaveBeenCalledOnce();
      expect(mockRedis.setEx).not.toHaveBeenCalled();
    });
  });

  describe("withCacheNullable", () => {
    // Keep the nullable wire format explicit in assertions.
    const box = (value: unknown): string => JSON.stringify({ __fb_nullable_v1: true, value });

    test("should return cached null without executing fn when boxed null is stored", async () => {
      const key = "test:nullable-key" as CacheKey;
      const fn = vi.fn().mockResolvedValue({ id: "fresh" });

      mockRedis.get.mockResolvedValue(box(null));

      const result = await cacheService.withCacheNullable(fn, key, 60000);

      expect(result).toBeNull();
      expect(fn).not.toHaveBeenCalled();
    });

    test("should compute, box, and cache null on miss", async () => {
      const key = "test:nullable-key" as CacheKey;
      const fn = vi.fn().mockResolvedValue(null);

      mockRedis.get.mockResolvedValue(null);

      const result = await cacheService.withCacheNullable(fn, key, 60000);

      expect(result).toBeNull();
      expect(fn).toHaveBeenCalledOnce();
      expect(mockRedis.setEx).toHaveBeenCalledWith(key, 60, box(null));
    });

    test("should compute, box, and cache a real value on miss", async () => {
      const key = "test:nullable-key" as CacheKey;
      const freshValue = { id: "real" };
      const fn = vi.fn().mockResolvedValue(freshValue);

      mockRedis.get.mockResolvedValue(null);

      const result = await cacheService.withCacheNullable(fn, key, 60000);

      expect(result).toEqual(freshValue);
      expect(fn).toHaveBeenCalledOnce();
      expect(mockRedis.setEx).toHaveBeenCalledWith(key, 60, box(freshValue));
    });

    test("should return boxed cached value without executing fn", async () => {
      const key = "test:nullable-key" as CacheKey;
      const cachedValue = { id: "cached" };
      const fn = vi.fn().mockResolvedValue({ id: "fresh" });

      mockRedis.get.mockResolvedValue(box(cachedValue));

      const result = await cacheService.withCacheNullable(fn, key, 60000);

      expect(result).toEqual(cachedValue);
      expect(fn).not.toHaveBeenCalled();
    });

    test("should treat unboxed legacy values as a cache miss and overwrite with boxed value", async () => {
      const key = "test:nullable-key" as CacheKey;
      const legacyCachedValue = { id: "legacy" };
      const freshValue = { id: "fresh" };
      const fn = vi.fn().mockResolvedValue(freshValue);

      mockRedis.get.mockResolvedValue(JSON.stringify(legacyCachedValue));

      const result = await cacheService.withCacheNullable(fn, key, 60000);

      expect(result).toEqual(freshValue);
      expect(fn).toHaveBeenCalledOnce();
      expect(mockRedis.setEx).toHaveBeenCalledWith(key, 60, box(freshValue));
      expect(logger.debug).toHaveBeenCalledWith(
        { key, ttlMs: 60000 },
        "Nullable cache entry is missing marker or value field; treating as cache miss and refreshing"
      );
    });

    test("should treat a marker-less object with a `value` field as a cache miss", async () => {
      const key = "test:nullable-key" as CacheKey;
      const collidingShape = { value: { id: "colliding" }, otherField: 123 };
      const freshValue = { id: "fresh" };
      const fn = vi.fn().mockResolvedValue(freshValue);

      mockRedis.get.mockResolvedValue(JSON.stringify(collidingShape));

      const result = await cacheService.withCacheNullable(fn, key, 60000);

      expect(result).toEqual(freshValue);
      expect(fn).toHaveBeenCalledOnce();
      expect(mockRedis.setEx).toHaveBeenCalledWith(key, 60, box(freshValue));
    });

    test("should treat a marker-only nullable envelope as a cache miss", async () => {
      const key = "test:nullable-key" as CacheKey;
      const malformedBox = { __fb_nullable_v1: true };
      const freshValue = { id: "fresh" };
      const fn = vi.fn().mockResolvedValue(freshValue);

      mockRedis.get.mockResolvedValue(JSON.stringify(malformedBox));

      const result = await cacheService.withCacheNullable(fn, key, 60000);

      expect(result).toEqual(freshValue);
      expect(fn).toHaveBeenCalledOnce();
      expect(mockRedis.setEx).toHaveBeenCalledWith(key, 60, box(freshValue));
    });

    test("should not cache undefined returned by a nullable callback", async () => {
      const key = "test:nullable-key" as CacheKey;
      const fn = vi.fn().mockResolvedValue(undefined);

      mockRedis.get.mockResolvedValue(null);

      const result = await cacheService.withCacheNullable(fn, key, 60000);

      expect(result).toBeUndefined();
      expect(fn).toHaveBeenCalledOnce();
      expect(mockRedis.setEx).not.toHaveBeenCalled();
    });

    test("should execute function directly when cache fails", async () => {
      const key = "test:key" as CacheKey;
      const expectedResult = { data: "result" };
      const fn = vi.fn().mockResolvedValue(expectedResult);

      mockRedis.get.mockRejectedValue(new Error("Redis connection failed"));

      const result = await cacheService.withCache(fn, key, 60000);

      // withCache now always returns the function result, even when cache fails
      expect(result).toEqual(expectedResult);
      expect(fn).toHaveBeenCalledOnce();
    });

    test("should execute function directly when validation fails", async () => {
      const invalidKey = "" as CacheKey; // Empty key should fail validation
      const expectedResult = { data: "result" };
      const fn = vi.fn().mockResolvedValue(expectedResult);

      const result = await cacheService.withCache(fn, invalidKey, 60000);

      expect(result).toEqual(expectedResult);
      expect(fn).toHaveBeenCalledOnce();
      // Should not attempt any cache operations when validation fails
      expect(mockRedis.get).not.toHaveBeenCalled();
      expect(mockRedis.setEx).not.toHaveBeenCalled();
    });

    test("should execute function directly when TTL validation fails", async () => {
      const key = "test:key" as CacheKey;
      const invalidTtl = 500; // Below minimum TTL of 1000ms
      const expectedResult = { data: "result" };
      const fn = vi.fn().mockResolvedValue(expectedResult);

      const result = await cacheService.withCache(fn, key, invalidTtl);

      expect(result).toEqual(expectedResult);
      expect(fn).toHaveBeenCalledOnce();
      // Should not attempt any cache operations when validation fails
      expect(mockRedis.get).not.toHaveBeenCalled();
      expect(mockRedis.setEx).not.toHaveBeenCalled();
    });
  });
});
