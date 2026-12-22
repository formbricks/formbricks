import { beforeEach, describe, expect, test, vi } from "vitest";
import { CacheService, MAX_COALESCED_FILLS } from "./service";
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

  // ENG-3762: concurrent misses for one key run the origin once per process. Every fill below is held
  // open on a deferred promise, so the callers overlap deterministically.
  describe("concurrent misses", () => {
    const BURST = 50;

    const deferred = <T>() => {
      let resolve!: (value: T) => void;
      let reject!: (reason: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };

    /** Lets every pending GET resolve and every caller reach its fill or its join. */
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    test("runs the origin once for a burst of misses on one key and gives every caller the value", async () => {
      const key = "test:burst" as CacheKey;
      const origin = deferred<{ data: string }>();
      const fn = vi.fn(() => origin.promise);
      mockRedis.get.mockResolvedValue(null);

      const calls = Array.from({ length: BURST }, () => cacheService.withCache(fn, key, 60000));
      await settle();
      expect(fn).toHaveBeenCalledOnce();

      origin.resolve({ data: "fresh" });
      const results = await Promise.all(calls);

      expect(results).toHaveLength(BURST);
      for (const result of results) expect(result).toEqual({ data: "fresh" });
      expect(mockRedis.setEx).toHaveBeenCalledOnce();
      expect(mockRedis.setEx).toHaveBeenCalledWith(key, 60, JSON.stringify({ data: "fresh" }));
    });

    test("gives each joining caller its own copy, as a cache hit would", async () => {
      const key = "test:copies" as CacheKey;
      const origin = deferred<{ list: string[] }>();
      mockRedis.get.mockResolvedValue(null);

      const first = cacheService.withCache(() => origin.promise, key, 60000);
      const second = cacheService.withCache(() => origin.promise, key, 60000);
      await settle();
      origin.resolve({ list: ["a"] });
      const [a, b] = await Promise.all([first, second]);

      a.list.push("mutated by the first caller");
      expect(b).toEqual({ list: ["a"] });
      expect(a).not.toBe(b);
    });

    test("does not coalesce different keys", async () => {
      mockRedis.get.mockResolvedValue(null);
      const fn = vi.fn().mockResolvedValue({ data: "fresh" });

      await Promise.all([
        cacheService.withCache(fn, "test:tenant-a" as CacheKey, 60000),
        cacheService.withCache(fn, "test:tenant-b" as CacheKey, 60000),
      ]);

      expect(fn).toHaveBeenCalledTimes(2);
    });

    test("shares the fill's failure with joining callers instead of sending them to the origin", async () => {
      const key = "test:failing" as CacheKey;
      const leader = deferred<{ data: string }>();
      const leaderFn = vi.fn(() => leader.promise);
      const joinerFn = vi.fn().mockResolvedValue({ data: "joiner's own" });
      mockRedis.get.mockResolvedValue(null);

      const leaderCall = cacheService.withCache(leaderFn, key, 60000);
      const joinerCalls = Array.from({ length: BURST - 1 }, () =>
        cacheService.withCache(joinerFn, key, 60000)
      );
      await settle();

      leader.reject(new Error("database unavailable"));

      await expect(leaderCall).rejects.toThrow("database unavailable");
      for (const joinerCall of joinerCalls) await expect(joinerCall).rejects.toThrow("database unavailable");
      expect(joinerFn).not.toHaveBeenCalled();
    });

    test("lets a joining caller compute its own value when the fill's value cannot be copied", async () => {
      const key = "test:uncopyable" as CacheKey;
      const leader = deferred<{ count: bigint }>();
      const joinerFn = vi.fn().mockResolvedValue({ count: 1 });
      mockRedis.get.mockResolvedValue(null);

      const leaderCall = cacheService.withCache(() => leader.promise, key, 60000);
      const joinerCall = cacheService.withCache(joinerFn, key, 60000);
      await settle();
      leader.resolve({ count: 1n });

      await expect(leaderCall).resolves.toEqual({ count: 1n });
      await expect(joinerCall).resolves.toEqual({ count: 1 });
      expect(joinerFn).toHaveBeenCalledOnce();
    });

    test("runs the origin once per replica: coalescing is process-local", async () => {
      const otherReplica = new CacheService(mockRedis as unknown as RedisClient);
      const key = "test:two-replicas" as CacheKey;
      const origin = deferred<{ data: string }>();
      const fn = vi.fn(() => origin.promise);
      mockRedis.get.mockResolvedValue(null);

      const calls = Array.from({ length: BURST }, (_, index) =>
        (index % 2 === 0 ? cacheService : otherReplica).withCache(fn, key, 60000)
      );
      await settle();
      origin.resolve({ data: "fresh" });
      await Promise.all(calls);

      expect(fn).toHaveBeenCalledTimes(2);
    });

    test("forgets a finished fill, so a later miss runs the origin again", async () => {
      const key = "test:sequential" as CacheKey;
      const fn = vi.fn().mockResolvedValue({ data: "fresh" });
      mockRedis.get.mockResolvedValue(null);

      await cacheService.withCache(fn, key, 60000);
      await cacheService.withCache(fn, key, 60000);

      expect(fn).toHaveBeenCalledTimes(2);
    });

    test("forgets a failed fill, so a later miss runs the origin again", async () => {
      const key = "test:failed-then-retried" as CacheKey;
      const fn = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({ data: "fresh" });
      mockRedis.get.mockResolvedValue(null);

      await expect(cacheService.withCache(fn, key, 60000)).rejects.toThrow("boom");
      await expect(cacheService.withCache(fn, key, 60000)).resolves.toEqual({ data: "fresh" });
      expect(fn).toHaveBeenCalledTimes(2);
    });

    test("coalesces when the cache read fails, and still returns the fresh value", async () => {
      const key = "test:redis-get-failing" as CacheKey;
      const origin = deferred<{ data: string }>();
      const fn = vi.fn(() => origin.promise);
      mockRedis.get.mockRejectedValue(new Error("Redis connection failed"));

      const calls = Array.from({ length: BURST }, () => cacheService.withCache(fn, key, 60000));
      await settle();
      origin.resolve({ data: "fresh" });

      for (const result of await Promise.all(calls)) expect(result).toEqual({ data: "fresh" });
      expect(fn).toHaveBeenCalledOnce();
    });

    test("runs the origin once for a burst of nullable misses and gives every caller the null", async () => {
      const key = "test:nullable-burst" as CacheKey;
      const origin = deferred<{ id: string } | null>();
      const fn = vi.fn(() => origin.promise);
      mockRedis.get.mockResolvedValue(null);

      const calls = Array.from({ length: BURST }, () => cacheService.withCacheNullable(fn, key, 60000));
      await settle();
      origin.resolve(null);

      for (const result of await Promise.all(calls)) expect(result).toBeNull();
      expect(fn).toHaveBeenCalledOnce();
      expect(mockRedis.setEx).toHaveBeenCalledOnce();
    });

    test("does not join a withCache fill to a withCacheNullable fill of the same key", async () => {
      const key = "test:both-wire-formats" as CacheKey;
      const plain = deferred<{ data: string }>();
      const nullableFn = vi.fn().mockResolvedValue(null);
      mockRedis.get.mockResolvedValue(null);

      const plainCall = cacheService.withCache(() => plain.promise, key, 60000);
      const nullableCall = cacheService.withCacheNullable(nullableFn, key, 60000);
      await settle();
      expect(nullableFn).toHaveBeenCalledOnce();

      plain.resolve({ data: "plain" });
      await expect(plainCall).resolves.toEqual({ data: "plain" });
      await expect(nullableCall).resolves.toBeNull();
    });

    test("runs a miss directly once the process holds the most fills it coalesces", async () => {
      const held = deferred<{ data: string }>();
      mockRedis.get.mockResolvedValue(null);
      const holding = Array.from({ length: MAX_COALESCED_FILLS }, (_, index) =>
        cacheService.withCache(() => held.promise, `test:held-${index}` as CacheKey, 60000)
      );
      await settle();

      const fn = vi.fn().mockResolvedValue({ data: "fresh" });
      await Promise.all([
        cacheService.withCache(fn, "test:over-the-cap" as CacheKey, 60000),
        cacheService.withCache(fn, "test:over-the-cap" as CacheKey, 60000),
      ]);
      expect(fn).toHaveBeenCalledTimes(2);

      held.resolve({ data: "held" });
      await Promise.all(holding);
    });

    test("does not coalesce when the cache is bypassed", async () => {
      mockRedis.isReady = false;
      const fn = vi.fn().mockResolvedValue({ data: "fresh" });

      await Promise.all([
        cacheService.withCache(fn, "test:bypassed" as CacheKey, 60000),
        cacheService.withCache(fn, "test:bypassed" as CacheKey, 60000),
      ]);

      expect(fn).toHaveBeenCalledTimes(2);
    });
  });
});
