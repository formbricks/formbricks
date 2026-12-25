import { type Mock, vi } from "vitest";
import type { logger } from "@formbricks/logger";
import type { RedisClient } from "../types/client";

// Mock logger
vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn<typeof logger.error>(),
    warn: vi.fn<typeof logger.warn>(),
    info: vi.fn<typeof logger.info>(),
    debug: vi.fn<typeof logger.debug>(),
  },
}));

export type MockRedisClient = {
  [K in "get" | "setEx" | "del" | "exists" | "ping"]: Mock<RedisClient[K]>;
} & { isReady: boolean; isOpen: boolean };

export const createMockRedisClient = (): MockRedisClient => ({
  get: vi.fn<RedisClient["get"]>(),
  setEx: vi.fn<RedisClient["setEx"]>(),
  del: vi.fn<RedisClient["del"]>(),
  exists: vi.fn<RedisClient["exists"]>(),
  ping: vi.fn<RedisClient["ping"]>().mockResolvedValue("PONG"),
  isReady: true,
  isOpen: true,
});

export const mockOrigin = <T>(value: T | Promise<T>) => vi.fn<() => Promise<T>>(() => Promise.resolve(value));
