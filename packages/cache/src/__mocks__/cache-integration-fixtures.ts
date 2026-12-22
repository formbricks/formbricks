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
