/* eslint-disable @typescript-eslint/require-await -- async helpers mock cache interfaces that must return promises without awaiting anything */
import { cacheService, checkRedisAvailability, delay } from "./__mocks__/cache-integration-fixtures";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { logger } from "@formbricks/logger";
import { createCacheKey } from "./cache-keys";
import { ErrorCode } from "./types/error";

// Check if Redis is available
let isRedisAvailable = false;

/**
 * Cache Integration Tests - End-to-End Redis Operations
 *
 * This test suite verifies that cache operations work correctly through the actual
 * CacheService API against a live Redis instance. These tests exercise real code paths
 * that the application uses in production.
 *
 * Prerequisites:
 * - Redis server must be running and accessible
 * - REDIS_URL environment variable must be set to a valid Redis connection string
 * - Tests will be automatically skipped if REDIS_URL is empty or Redis client is not available
 *
 * Running the tests:
 * Local development: cd packages/cache && npx vitest run src/cache-integration.test.ts
 * CI Environment: Tests run automatically in E2E workflow with Redis/Valkey service
 *
 * Test Scenarios:
 *
 * 1. Basic Cache Operations
 *    - Purpose: Verify basic get/set/del operations work correctly
 *    - Method: Set a value, get it, delete it, verify deletion
 *    - Expected: All operations succeed with correct return values
 *    - Failure Indicates: Basic Redis connectivity or operation issues
 *
 * 2. withCache Miss/Hit Pattern
 *    - Purpose: Verify cache-aside pattern implementation
 *    - Method: Call withCache twice with expensive function
 *    - Expected: First call executes function (miss), second call returns cached value (hit)
 *    - Failure Indicates: Cache miss/hit logic not working correctly
 *
 * 3. Cache Invalidation
 *    - Purpose: Verify that del() clears cache and forces recomputation
 *    - Method: Cache a value, invalidate it, call withCache again
 *    - Expected: Function executes again after invalidation
 *    - Failure Indicates: Cache invalidation not working
 *
 * 4. TTL Expiry Behavior
 *    - Purpose: Verify automatic cache expiration
 *    - Method: Set value with short TTL, wait for expiration, verify gone
 *    - Expected: Value expires automatically and subsequent calls recompute
 *    - Failure Indicates: TTL not working correctly
 *
 * 5. Concurrent Cache Operations
 *    - Purpose: Test thread safety of cache operations
 *    - Method: Multiple concurrent get/set operations on same key
 *    - Expected: No corruption, consistent behavior
 *    - Failure Indicates: Race conditions in cache operations
 *
 * 6. Different Data Types
 *    - Purpose: Verify serialization works for various data types
 *    - Method: Store objects, arrays, primitives, complex nested data
 *    - Expected: Data round-trips correctly without corruption
 *    - Failure Indicates: Serialization/deserialization issues
 *
 * 7. Error Handling
 *    - Purpose: Verify graceful error handling when Redis is unavailable
 *    - Method: Test operations when Redis connection is lost
 *    - Expected: Graceful degradation, proper error types returned
 *    - Failure Indicates: Poor error handling
 *
 * Success Indicators:
 * ✅ All cache operations complete successfully
 * ✅ Cache hits/misses behave as expected
 * ✅ TTL expiration works correctly
 * ✅ Data integrity maintained across operations
 * ✅ Proper error handling when Redis unavailable
 *
 * Failure Indicators:
 * ❌ Cache operations fail unexpectedly
 * ❌ Cache hits don't work (always executing expensive operations)
 * ❌ TTL not expiring keys
 * ❌ Data corruption or serialization issues
 * ❌ Poor error handling
 */

describe("Cache Integration Tests - End-to-End Redis Operations", () => {
  beforeAll(async () => {
    // Check Redis availability first
    isRedisAvailable = await checkRedisAvailability();

    if (!isRedisAvailable) {
      logger.info("🟡 Cache Integration Tests: Redis not available - tests will be skipped");
      logger.info("   To run these tests locally, ensure Redis is running and REDIS_URL is set");
      return;
    }

    logger.info("🟢 Cache Integration Tests: Redis available - tests will run");

    // Clear any existing test keys
    if (cacheService) {
      const redis = cacheService.getRedisClient();
      if (redis) {
        const testKeys = await redis.keys("fb:cache:test:*");
        if (testKeys.length > 0) {
          await redis.del(testKeys);
        }
      }
    }
  });

  afterAll(async () => {
    // Clean up test keys
    if (!isRedisAvailable || !cacheService) {
      logger.info("Skipping cleanup: Redis not available");
      return;
    }

    const redis = cacheService.getRedisClient();
    if (redis) {
      const testKeys = await redis.keys("fb:cache:test:*");
      if (testKeys.length > 0) {
        await redis.del(testKeys);
      }
    }
  });

  test("Concurrent cache operations: thread safety", async () => {
    if (!isRedisAvailable || !cacheService) {
      logger.info("Skipping test: Redis not available");
      return;
    }

    const baseKey = "concurrent-test";
    let globalExecutionCount = 0;

    const expensiveFunction = async (
      id: number
    ): Promise<{ id: number; execution: number; timestamp: number }> => {
      globalExecutionCount++;
      // Simulate expensive operation with variable delay
      await delay(Math.random() * 50 + 10);
      return {
        id,
        execution: globalExecutionCount,
        timestamp: Date.now(),
      };
    };

    // Clear any existing cache keys
    const redis = cacheService.getRedisClient();
    if (redis) {
      const existingKeys = await redis.keys(`fb:cache:${baseKey}*`);
      if (existingKeys.length > 0) {
        await redis.del(existingKeys);
      }
    }

    logger.info("Starting concurrent cache operations...");

    // Create multiple concurrent operations on different keys
    const concurrentOperations = Array.from({ length: 10 }, async (_, i) => {
      const key = createCacheKey.workspace.state(`${baseKey}-${i}`);

      // Each "thread" makes the same call twice - first should miss, second should hit
      const firstCall = await cacheService!.withCache(() => expensiveFunction(i), key, 30000);
      const secondCall = await cacheService!.withCache(() => expensiveFunction(i), key, 30000);

      return { i, firstCall, secondCall };
    });

    const results = await Promise.all(concurrentOperations);

    logger.info(`Completed ${results.length} concurrent operations`);

    // Verify each operation behaved correctly
    results.forEach(({ i, firstCall, secondCall }) => {
      // First call should have executed the function
      expect(firstCall.id).toBe(i);

      // Second call should return the cached value (identical to first)
      expect(secondCall).toEqual(firstCall);

      logger.info(`Operation ${i}: first=${firstCall.execution}, second=${secondCall.execution} (cached)`);
    });

    // Verify we executed exactly 10 functions (one per unique key)
    expect(globalExecutionCount).toBe(10);
    logger.info(
      `✅ Concurrent operations completed successfully - ${globalExecutionCount} function executions`
    );
  }, 30000);

  test("Different data types: serialization correctness", async () => {
    if (!isRedisAvailable || !cacheService) {
      logger.info("Skipping test: Redis not available");
      return;
    }

    // Null serialization is covered below via withCacheNullable.
    const testCases = [
      { name: "string", value: "Hello, World!" },
      { name: "number", value: 42.5 },
      { name: "boolean", value: true },
      { name: "array", value: [1, "two", { three: 3 }, null, true] },
      {
        name: "object",
        value: {
          id: 123,
          name: "Test Object",
          nested: {
            array: [1, 2, 3],
            date: new Date().toISOString(),
            bool: false,
          },
        },
      },
      {
        name: "complex",
        value: {
          users: [
            { id: 1, name: "Alice", roles: ["admin", "user"] },
            { id: 2, name: "Bob", roles: ["user"] },
          ],
          metadata: {
            version: "1.0.0",
            created: new Date().toISOString(),
            features: {
              cache: true,
              rateLimit: true,
              audit: false,
            },
          },
        },
      },
    ];

    logger.info(`Testing serialization for ${testCases.length} data types...`);

    for (const testCase of testCases) {
      const key = createCacheKey.workspace.state(`serialization-${testCase.name}`);

      logger.info(`Testing ${testCase.name} type...`);

      // Set the value
      const setResult = await cacheService.set(key, testCase.value, 30000);
      expect(setResult.ok).toBe(true);

      // Get the value back
      const getResult = await cacheService.get(key);
      expect(getResult).toEqual({ ok: true, data: testCase.value });

      // Test through withCache as well
      let functionCalled = false;
      const cachedResult = await cacheService.withCache(
        async () => {
          functionCalled = true;
          return testCase.value;
        },
        key,
        30000
      );

      // Should hit cache, not call function
      expect(functionCalled).toBe(false);
      expect(cachedResult).toEqual(testCase.value);

      logger.info(`✅ ${testCase.name} serialization successful`);
    }

    // Raw cache.set(null) should be a nullable-cache miss.
    const nullKey = createCacheKey.workspace.state("serialization-null");
    await cacheService.del([nullKey]);
    const nullSetResult = await cacheService.set(nullKey, null, 30000);
    expect(nullSetResult.ok).toBe(true);
    const nullGetResult = await cacheService.get(nullKey);
    expect(nullGetResult).toEqual({ ok: true, data: null });
    let nullFnCalled = false;
    const nullCached = await cacheService.withCacheNullable(
      async () => {
        nullFnCalled = true;
        return "should-not-be-returned";
      },
      nullKey,
      30000
    );
    expect(nullFnCalled).toBe(true);
    expect(nullCached).toBe("should-not-be-returned");
    logger.info("✅ withCacheNullable correctly ignores entries written via raw cache.set(null)");

    logger.info("✅ All data types serialized correctly");
  }, 20000);

  test("Error handling: graceful degradation when operations fail", async () => {
    if (!isRedisAvailable || !cacheService) {
      logger.info("Skipping test: Redis not available");
      return;
    }

    // Test with invalid TTL (should handle gracefully)
    const validKey = createCacheKey.workspace.state("error-test");
    const invalidTtl = -1000; // Negative TTL should be invalid

    logger.info("Testing error handling with invalid inputs...");

    const setResult = await cacheService.set(validKey, "test", invalidTtl);
    expect(setResult).toEqual({ ok: false, error: { code: ErrorCode.CacheValidationError } });
    logger.info("✅ Set with invalid TTL handled gracefully");

    // Test withCache error handling with invalid TTL
    let functionCalled = false;

    const withCacheResult = await cacheService.withCache(
      async () => {
        functionCalled = true;
        return "test result";
      },
      validKey,
      invalidTtl
    );

    // Function should still be called even if cache fails
    expect(functionCalled).toBe(true);
    expect(withCacheResult).toBe("test result");
    logger.info("✅ withCache gracefully degraded to function execution when cache failed");

    logger.info("✅ Error handling tests completed successfully");
  }, 15000);

  test("withCacheNullable: round-trips real values and cached nulls without re-executing fn", async () => {
    if (!isRedisAvailable || !cacheService) {
      logger.info("Skipping test: Redis not available");
      return;
    }

    const realKey = createCacheKey.workspace.state("nullable-real");
    const nullKey = createCacheKey.workspace.state("nullable-null");
    let realCalls = 0;
    let nullCalls = 0;

    const realFn = async (): Promise<{ id: string } | null> => {
      realCalls++;
      return { id: `real-${realCalls}` };
    };
    const nullFn = async (): Promise<{ id: string } | null> => {
      nullCalls++;
      return null;
    };

    await cacheService.del([realKey, nullKey]);

    const realFirst = await cacheService.withCacheNullable(realFn, realKey, 60000);
    const nullFirst = await cacheService.withCacheNullable(nullFn, nullKey, 60000);
    expect(realFirst).toEqual({ id: "real-1" });
    expect(nullFirst).toBeNull();
    expect(realCalls).toBe(1);
    expect(nullCalls).toBe(1);

    const realSecond = await cacheService.withCacheNullable(realFn, realKey, 60000);
    const nullSecond = await cacheService.withCacheNullable(nullFn, nullKey, 60000);
    expect(realSecond).toEqual({ id: "real-1" });
    expect(nullSecond).toBeNull();
    expect(realCalls).toBe(1);
    expect(nullCalls).toBe(1);

    await cacheService.del([realKey, nullKey]);
    logger.info("✅ withCacheNullable round-trip confirmed for real and null values");
  }, 15000);
});
