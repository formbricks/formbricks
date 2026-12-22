import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { CacheService } from "./service";
import type { RedisClient } from "./types/client";
import { ErrorCode } from "./types/error";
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

  test("bounds a raw Redis operation before discarding a stalled client", async () => {
    vi.useFakeTimers();
    try {
      const onTimeout = vi.fn();
      cacheService = new CacheService(mockRedis as unknown as RedisClient, onTimeout);
      mockRedis.get.mockReturnValue(new Promise<string>(() => {}));

      const operation = cacheService.runRedisOperation((redis) => redis.get("test:key"));
      // eslint-disable-next-line vitest/valid-expect -- awaited below, once the fake timers have fired the rejection
      const assertion = expect(operation).rejects.toThrow("Redis operation timed out");
      await vi.advanceTimersByTimeAsync(500);
      await assertion;

      expect(onTimeout).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(onTimeout).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("get", () => {
    test("should return parsed JSON value when found", async () => {
      const key = "test:key" as CacheKey;
      const value = { data: "test" };
      mockRedis.get.mockResolvedValue(JSON.stringify(value));

      const result = await cacheService.get(key);

      expect(result).toEqual({ ok: true, data: value });
      expect(mockRedis.get).toHaveBeenCalledWith(key);
    });

    test("should return null when key not found", async () => {
      const key = "test:key" as CacheKey;
      mockRedis.get.mockResolvedValue(null);

      const result = await cacheService.get(key);

      expect(result).toEqual({ ok: true, data: null });
    });

    test("should return error when JSON parse fails (corrupted data)", async () => {
      const key = "test:key" as CacheKey;
      const corruptedValue = "invalid json {broken";
      mockRedis.get.mockResolvedValue(corruptedValue);

      const result = await cacheService.get(key);

      expect(result).toEqual({ ok: false, error: { code: ErrorCode.CacheCorruptionError } });
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          key,
          parseError: expect.objectContaining({
            name: "SyntaxError",
            message: expect.stringContaining("JSON") as string,
          }) as Error,
        }),
        "Corrupted cache data detected, treating as cache miss"
      );
    });

    test("should return validation error for empty key", async () => {
      const key = "" as CacheKey;

      const result = await cacheService.get(key);

      expect(result).toEqual({ ok: false, error: { code: ErrorCode.CacheValidationError } });
    });

    test("should return validation error for whitespace-only key", async () => {
      const key = "   " as CacheKey;

      const result = await cacheService.get(key);

      expect(result).toEqual({ ok: false, error: { code: ErrorCode.CacheValidationError } });
    });

    test("should return error when Redis operation fails", async () => {
      const key = "test:key" as CacheKey;
      mockRedis.get.mockRejectedValue(new Error("Redis connection failed"));

      const result = await cacheService.get(key);

      expect(result).toEqual({ ok: false, error: { code: ErrorCode.RedisOperationError } });
      expect(logger.error).toHaveBeenCalledWith(
        { error: expect.any(Error), key }, // eslint-disable-line @typescript-eslint/no-unsafe-assignment -- Testing error handling with any Error type
        "Cache get operation failed"
      );
    });

    test("should handle string values correctly", async () => {
      const key = "test:key" as CacheKey;
      const value = "simple string";
      mockRedis.get.mockResolvedValue(JSON.stringify(value));

      const result = await cacheService.get(key);

      expect(result).toEqual({ ok: true, data: value });
    });

    test("should handle number values correctly", async () => {
      const key = "test:key" as CacheKey;
      const value = 42;
      mockRedis.get.mockResolvedValue(JSON.stringify(value));

      const result = await cacheService.get(key);

      expect(result).toEqual({ ok: true, data: value });
    });

    test("should handle boolean values correctly", async () => {
      const key = "test:key" as CacheKey;
      const value = false;
      mockRedis.get.mockResolvedValue(JSON.stringify(value));

      const result = await cacheService.get(key);

      expect(result).toEqual({ ok: true, data: value });
    });

    test("should handle nested object values correctly", async () => {
      const key = "test:key" as CacheKey;
      const value = { nested: { deeply: { value: "test" } }, array: [1, 2, 3] };
      mockRedis.get.mockResolvedValue(JSON.stringify(value));

      const result = await cacheService.get(key);

      expect(result).toEqual({ ok: true, data: value });
    });
  });

  describe("exists", () => {
    test("should return true when key exists", async () => {
      const key = "test:key" as CacheKey;
      mockRedis.exists.mockResolvedValue(1);

      const result = await cacheService.exists(key);

      expect(result).toEqual({ ok: true, data: true });
      expect(mockRedis.exists).toHaveBeenCalledWith(key);
    });

    test("should return false when key does not exist", async () => {
      const key = "test:key" as CacheKey;
      mockRedis.exists.mockResolvedValue(0);

      const result = await cacheService.exists(key);

      expect(result).toEqual({ ok: true, data: false });
    });

    test("should return validation error for empty key", async () => {
      const key = "" as CacheKey;

      const result = await cacheService.exists(key);

      expect(result).toEqual({ ok: false, error: { code: ErrorCode.CacheValidationError } });
    });

    test("should return error when Redis operation fails", async () => {
      const key = "test:key" as CacheKey;
      mockRedis.exists.mockRejectedValue(new Error("Redis connection failed"));

      const result = await cacheService.exists(key);

      expect(result).toEqual({ ok: false, error: { code: ErrorCode.RedisOperationError } });
      expect(logger.error).toHaveBeenCalledWith(
        { error: expect.any(Error), key }, // eslint-disable-line @typescript-eslint/no-unsafe-assignment -- Testing error handling with any Error type
        "Cache exists operation failed"
      );
    });

    test("should handle multiple keys existing", async () => {
      const key = "test:key" as CacheKey;
      mockRedis.exists.mockResolvedValue(2); // Multiple keys exist

      const result = await cacheService.exists(key);

      expect(result).toEqual({ ok: true, data: true });
    });
  });

  describe("set", () => {
    test("should store JSON serialized value with TTL", async () => {
      const key = "test:key" as CacheKey;
      const value = { data: "test" };
      const ttlMs = 60000;

      const result = await cacheService.set(key, value, ttlMs);

      expect(result.ok).toBe(true);
      expect(mockRedis.setEx).toHaveBeenCalledWith(key, 60, JSON.stringify(value));
    });

    test("should convert TTL from milliseconds to seconds", async () => {
      const key = "test:key" as CacheKey;
      const value = "test";
      const ttlMs = 5500; // 5.5 seconds

      const result = await cacheService.set(key, value, ttlMs);

      expect(result.ok).toBe(true);
      expect(mockRedis.setEx).toHaveBeenCalledWith(key, 5, JSON.stringify(value));
    });

    test("should warn and skip the write when value is undefined", async () => {
      const key = "test:key" as CacheKey;
      const value = undefined;
      const ttlMs = 60000;

      const result = await cacheService.set(key, value, ttlMs);

      expect(result.ok).toBe(true);
      expect(mockRedis.setEx).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        { key, ttlMs },
        "cache.set called with undefined; skipping write"
      );
    });

    test("should store null values as JSON", async () => {
      const key = "test:key" as CacheKey;
      const value = null;
      const ttlMs = 60000;

      const result = await cacheService.set(key, value, ttlMs);

      expect(result.ok).toBe(true);
      expect(mockRedis.setEx).toHaveBeenCalledWith(key, 60, "null");
    });

    test("should return validation error for invalid TTL", async () => {
      const key = "test:key" as CacheKey;
      const value = "test";

      const result1 = await cacheService.set(key, value, 0);
      const result2 = await cacheService.set(key, value, -1);
      const result3 = await cacheService.set(key, value, 500); // Below 1000ms minimum

      const validationError = { ok: false, error: { code: ErrorCode.CacheValidationError } };
      expect(result1).toEqual(validationError);
      expect(result2).toEqual(validationError);
      expect(result3).toEqual(validationError);
    });

    test("should return validation error for empty key", async () => {
      const key = "" as CacheKey;
      const value = "test";

      const result = await cacheService.set(key, value, 1000);

      expect(result).toEqual({ ok: false, error: { code: ErrorCode.CacheValidationError } });
    });

    test("should return error when Redis operation fails", async () => {
      const key = "test:key" as CacheKey;
      const value = "test";
      const ttlMs = 60000;
      mockRedis.setEx.mockRejectedValue(new Error("Redis connection failed"));

      const result = await cacheService.set(key, value, ttlMs);

      expect(result).toEqual({ ok: false, error: { code: ErrorCode.RedisOperationError } });
      expect(logger.error).toHaveBeenCalledWith(
        { error: expect.any(Error), key, ttlMs }, // eslint-disable-line @typescript-eslint/no-unsafe-assignment -- Testing error handling with any Error type
        "Cache set operation failed"
      );
    });

    test("should handle complex data types correctly", async () => {
      const key = "test:key" as CacheKey;
      const value = {
        string: "test",
        number: 42,
        boolean: true,
        array: [1, 2, 3],
        nested: { level: { deep: "value" } },
        nullValue: null,
      };
      const ttlMs = 60000;

      const result = await cacheService.set(key, value, ttlMs);

      expect(result.ok).toBe(true);
      expect(mockRedis.setEx).toHaveBeenCalledWith(key, 60, JSON.stringify(value));
    });
  });

  describe("del", () => {
    test("should delete single key", async () => {
      const key = "test:key" as CacheKey;

      const result = await cacheService.del([key]);

      expect(result.ok).toBe(true);
      expect(mockRedis.del).toHaveBeenCalledWith(key);
    });

    // Redis Cluster rejects a multi-key DEL whose keys hash to different slots (CROSSSLOT).
    test("deletes multiple keys one DEL each, so keys in different cluster slots can be cleared", async () => {
      const keys = ["test:key1", "test:key2"] as CacheKey[];

      const result = await cacheService.del(keys);

      expect(result.ok).toBe(true);
      expect(mockRedis.del).toHaveBeenCalledTimes(2);
      expect(mockRedis.del).toHaveBeenNthCalledWith(1, "test:key1");
      expect(mockRedis.del).toHaveBeenNthCalledWith(2, "test:key2");
    });

    test("should be idempotent (not throw if key missing)", async () => {
      const key = "nonexistent:key" as CacheKey;
      mockRedis.del.mockResolvedValue(0);

      const result = await cacheService.del([key]);

      expect(result.ok).toBe(true);
    });

    test("should handle empty array gracefully", async () => {
      const result = await cacheService.del([]);

      expect(result.ok).toBe(true);
      expect(mockRedis.del).not.toHaveBeenCalled();
    });

    test("should return validation error for empty key in array", async () => {
      const keys = ["valid:key", ""] as CacheKey[];

      const result = await cacheService.del(keys);

      expect(result).toEqual({ ok: false, error: { code: ErrorCode.CacheValidationError } });
    });

    test("should return error when Redis is not ready/open", async () => {
      const keys = ["test:key1", "test:key2"] as CacheKey[];
      mockRedis.isReady = false;
      mockRedis.isOpen = false;

      const result = await cacheService.del(keys);

      expect(result).toEqual({ ok: false, error: { code: ErrorCode.RedisConnectionError } });
    });

    test("should return error when Redis operation fails", async () => {
      const keys = ["test:key1", "test:key2"] as CacheKey[];
      mockRedis.del.mockRejectedValue(new Error("Redis connection failed"));

      const result = await cacheService.del(keys);

      expect(result).toEqual({ ok: false, error: { code: ErrorCode.RedisOperationError } });
      expect(logger.error).toHaveBeenCalledWith(
        { error: expect.any(Error), keys }, // eslint-disable-line @typescript-eslint/no-unsafe-assignment -- Testing error handling with any Error type
        "Cache delete operation failed"
      );
    });

    test("should validate all keys before deletion", async () => {
      const keys = ["valid:key1", "   ", "valid:key2"] as CacheKey[];

      const result = await cacheService.del(keys);

      expect(result).toEqual({ ok: false, error: { code: ErrorCode.CacheValidationError } });
      expect(mockRedis.del).not.toHaveBeenCalled();
    });
  });
});
