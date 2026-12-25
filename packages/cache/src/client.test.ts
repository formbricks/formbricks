import { rootCertificates } from "node:tls";
import type { createClient } from "redis";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import type { RedisClient } from "@/types/client";
import { ErrorCode } from "@/types/error";
import { createRedisClientFromEnv, getCacheService, resetCacheFactory } from "./client";
import { CacheService } from "./service";

const mockCreateClient = vi.hoisted(() =>
  vi.fn<(...args: Parameters<typeof createClient>) => Partial<RedisClient>>()
);

vi.mock("redis", () => ({ createClient: mockCreateClient }));

// Mock the logger
vi.mock("@formbricks/logger", () => ({
  logger: {
    info: vi.fn<typeof logger.info>(),
    error: vi.fn<typeof logger.error>(),
    warn: vi.fn<typeof logger.warn>(),
    debug: vi.fn<typeof logger.debug>(),
  },
}));

const createMockClient = (ready = true) => {
  const client = {
    isOpen: ready,
    isReady: ready,
    on: vi.fn<RedisClient["on"]>(),
    connect: vi.fn<RedisClient["connect"]>(),
    destroy: vi.fn<RedisClient["destroy"]>(),
  };
  vi.mocked(client.connect, { partial: true }).mockResolvedValue(client);
  return client;
};

describe("@formbricks/cache factory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.REDIS_URL;
    delete process.env.REDIS_TLS_CA;
    resetCacheFactory();
  });

  describe("createRedisClientFromEnv", () => {
    test("passes private trust and strict verification to the cache connection", async () => {
      process.env.REDIS_URL = "rediss://127.0.0.1:6378";
      process.env.REDIS_TLS_CA = rootCertificates[0];
      const client = createMockClient();
      mockCreateClient.mockReturnValue(client);

      expect((await createRedisClientFromEnv()).ok).toBe(true);
      expect(mockCreateClient).toHaveBeenCalledWith(
        expect.objectContaining({
          socket: {
            tls: true,
            ca: [rootCertificates[0].trim()],
            rejectUnauthorized: true,
            connectTimeout: 750,
            reconnectStrategy: false,
          },
        })
      );
    });

    test("fails configuration before opening a connection when a CA is supplied for plaintext", async () => {
      process.env.REDIS_URL = "redis://localhost:6379";
      process.env.REDIS_TLS_CA = rootCertificates[0];

      expect(await createRedisClientFromEnv()).toEqual({
        ok: false,
        error: { code: ErrorCode.RedisConfigurationError },
      });
      expect(mockCreateClient).not.toHaveBeenCalled();
    });

    test("should return error when REDIS_URL is not set", async () => {
      const result = await createRedisClientFromEnv();

      expect(result).toEqual({ ok: false, error: { code: ErrorCode.RedisConfigurationError } });
    });

    test("should create client when REDIS_URL is set", async () => {
      process.env.REDIS_URL = "redis://localhost:6379";

      const mockClient = createMockClient();

      mockCreateClient.mockReturnValue(mockClient);

      const result = await createRedisClientFromEnv();

      expect(result).toEqual({ ok: true, data: mockClient });

      expect(mockCreateClient).toHaveBeenCalledWith({
        url: "redis://localhost:6379",
        socket: {
          connectTimeout: 750,
          reconnectStrategy: false,
        },
        disableOfflineQueue: true,
        commandsQueueMaxLength: 1000,
        pingInterval: 300_000,
      });

      // Verify event handlers are set up
      expect(mockClient.on).toHaveBeenCalledWith("error", expect.any(Function));
      expect(mockClient.on).toHaveBeenCalledWith("connect", expect.any(Function));
      expect(mockClient.on).toHaveBeenCalledWith("ready", expect.any(Function));
      expect(mockClient.on).toHaveBeenCalledWith("end", expect.any(Function));
    });

    test("should return error when client connection fails", async () => {
      process.env.REDIS_URL = "redis://localhost:6379";

      const mockClient = createMockClient(false);
      mockClient.connect.mockRejectedValueOnce(new Error("Connection failed"));

      mockCreateClient.mockReturnValue(mockClient);

      const result = await createRedisClientFromEnv();

      expect(result).toEqual({ ok: false, error: { code: ErrorCode.RedisConnectionError } });

      // Verify client was created and connect was attempted
      expect(mockCreateClient).toHaveBeenCalledWith({
        url: "redis://localhost:6379",
        socket: {
          connectTimeout: 750,
          reconnectStrategy: false,
        },
        disableOfflineQueue: true,
        commandsQueueMaxLength: 1000,
        pingInterval: 300_000,
      });
      expect(mockClient.connect).toHaveBeenCalled();
    });
  });

  describe("getCacheService", () => {
    test("should return error when environment client creation fails", async () => {
      // Don't set REDIS_URL to trigger configuration error

      const result = await getCacheService();

      expect(result).toEqual({ ok: false, error: { code: ErrorCode.RedisConfigurationError } });
    });

    test("should create cache service successfully with valid environment", async () => {
      process.env.REDIS_URL = "redis://localhost:6379";

      const mockClient = createMockClient();

      mockCreateClient.mockReturnValue(mockClient);

      const result = await getCacheService();

      expect(result).toEqual({ ok: true, data: expect.any(CacheService) as CacheService });
    });

    test("should handle concurrent initialization safely", async () => {
      process.env.REDIS_URL = "redis://localhost:6379";

      const mockClient = createMockClient();

      mockCreateClient.mockReturnValue(mockClient);

      // Start multiple concurrent calls
      const promises = Array(3)
        .fill(null)
        .map(() => getCacheService());
      const results = await Promise.all(promises);

      // All should succeed and return the same instance
      const services = results.map((result) => (result.ok ? result.data : result.error));
      expect(services[0]).toBeInstanceOf(CacheService);
      expect(services[1]).toBe(services[0]);
      expect(services[2]).toBe(services[0]);

      // Only one client should have been created
      expect(mockCreateClient).toHaveBeenCalledTimes(1);
    });

    test("discards a connection that becomes unready before opening another", async () => {
      process.env.REDIS_URL = "redis://localhost:6379";
      const mockClient = createMockClient();
      mockCreateClient.mockReturnValue(mockClient);

      expect((await getCacheService()).ok).toBe(true);
      mockClient.isReady = false;

      expect(await getCacheService()).toEqual({
        ok: false,
        error: { code: ErrorCode.RedisConnectionError },
      });
      expect(mockClient.destroy).toHaveBeenCalledOnce();
      expect(mockCreateClient).toHaveBeenCalledTimes(1);
      expect((await getCacheService()).ok).toBe(false);
      expect(mockCreateClient).toHaveBeenCalledTimes(1);
    });

    test("does not extend backoff when another module instance already discarded the client", async () => {
      process.env.REDIS_URL = "redis://localhost:6379";
      const now = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(now);
      const random = vi.spyOn(Math, "random").mockReturnValue(0);
      const firstClient = createMockClient();
      const nextClient = createMockClient();
      mockCreateClient.mockReturnValueOnce(firstClient).mockReturnValueOnce(nextClient);

      try {
        expect((await getCacheService()).ok).toBe(true);
        vi.resetModules();
        const anotherModule = await import("./client");
        expect((await anotherModule.getCacheService()).ok).toBe(true);

        firstClient.isReady = false;
        firstClient.isOpen = false;
        const onError = firstClient.on.mock.calls.find(([event]) => event === "error")?.[1];
        expect(onError).toBeDefined();
        onError?.(new Error("socket closed"));

        clock.mockReturnValue(now + 1001);
        expect((await anotherModule.getCacheService()).ok).toBe(false);
        expect((await anotherModule.getCacheService()).ok).toBe(true);
        expect(mockCreateClient).toHaveBeenCalledTimes(2);
      } finally {
        clock.mockRestore();
        random.mockRestore();
      }
    });

    test("should allow retry after failed initialization", async () => {
      const now = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(now);
      process.env.REDIS_URL = "redis://localhost:6379";

      const mockClient = createMockClient();
      mockClient.connect.mockRejectedValueOnce(new Error("Connection failed"));

      mockCreateClient.mockReturnValue(mockClient);

      // First call should fail
      const firstResult = await getCacheService();
      expect(firstResult.ok).toBe(false);

      // An open circuit rejects immediately; one request probes after the cooldown.
      expect((await getCacheService()).ok).toBe(false);
      clock.mockReturnValue(now + 5000);
      const secondResult = await getCacheService();
      expect(secondResult.ok).toBe(true);
      clock.mockRestore();
    });

    test("should handle connection failure and return error", async () => {
      process.env.REDIS_URL = "redis://localhost:6379";

      const mockClient = createMockClient(false);
      mockClient.connect.mockRejectedValueOnce(new Error("Connection failed"));

      mockCreateClient.mockReturnValue(mockClient);

      // Call should fail
      const result = await getCacheService();
      expect(result).toEqual({ ok: false, error: { code: ErrorCode.RedisConnectionError } });

      expect(mockClient.connect).toHaveBeenCalledTimes(1);
    });

    test("should handle connection errors gracefully", async () => {
      process.env.REDIS_URL = "redis://localhost:6379";
      const cause = Object.assign(new Error("private connection detail"), { code: "ECONNRESET" });

      const mockClient = createMockClient(false);
      mockClient.connect.mockRejectedValueOnce(new Error("Connection failed"));
      mockClient.destroy.mockRejectedValueOnce(new AggregateError([cause], "private destroy detail"));

      mockCreateClient.mockReturnValue(mockClient);

      // Call should fail with connection error
      const result = await getCacheService();
      expect(result).toEqual({ ok: false, error: { code: ErrorCode.RedisConnectionError } });
      await vi.waitFor(() =>
        expect(logger.error).toHaveBeenCalledWith(
          { name: "AggregateError", causes: [{ name: "Error", code: "ECONNRESET" }] },
          "Error destroying Redis client"
        )
      );
      expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain("private connection detail");
      expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain("private destroy detail");
    });
  });

  describe("resetCacheFactory", () => {
    test("should reset singleton and initializing state", async () => {
      process.env.REDIS_URL = "redis://localhost:6379";

      const mockClient = createMockClient();

      mockCreateClient.mockReturnValue(mockClient);

      // Create initial service
      const firstResult = await getCacheService();
      expect(firstResult.ok).toBe(true);

      // Reset the factory
      resetCacheFactory();

      // Create another service - should create a new instance
      const secondResult = await getCacheService();
      expect(secondResult.ok).toBe(true);

      // Should have called createClient twice (once for each service)
      expect(mockCreateClient).toHaveBeenCalledTimes(2);
    });
  });
});
