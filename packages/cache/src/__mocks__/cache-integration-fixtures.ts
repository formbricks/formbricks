import { logger } from "@formbricks/logger";
import { getCacheService } from "../client";
import type { CacheService } from "../service";

export let cacheService: CacheService | null = null;

// Helper to reduce nesting depth
export const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

// Test Redis availability
export async function checkRedisAvailability(): Promise<boolean> {
  try {
    const cacheServiceResult = await getCacheService();
    if (!cacheServiceResult.ok) {
      logger.info("Cache service unavailable - Redis not available");
      return false;
    }

    const isAvailable = await cacheServiceResult.data.isRedisAvailable();
    if (isAvailable) {
      logger.info("Redis availability check successful - Redis is available");
      cacheService = cacheServiceResult.data;
      return true;
    }

    logger.info("Redis availability check failed - Redis not available");
    return false;
  } catch (error) {
    logger.error({ error }, "Error checking Redis availability");
    return false;
  }
}

// Check if Redis is available
export let isRedisAvailable = false;

export const setUpCacheIntegrationSuite = async () => {
  // Check Redis availability first
  isRedisAvailable = await checkRedisAvailability();

  if (!isRedisAvailable) {
    // A caller that names a Redis expects these tests to reach it. Returning here would count every
    // test as passed, which is how CI's step ran none of them while REDIS_URL never reached it.
    if (process.env.REDIS_URL) {
      throw new Error("REDIS_URL is set, but the cache integration tests cannot reach Redis");
    }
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
};

export const tearDownCacheIntegrationSuite = async () => {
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
};
