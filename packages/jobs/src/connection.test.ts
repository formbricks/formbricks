import { type default as IORedis, type RedisOptions } from "ioredis";
import { rootCertificates } from "node:tls";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createMockLogger, createMockRedisConnection } from "../test/boundary-mocks";
import {
  PRODUCER_HEARTBEAT_INTERVAL_MS,
  closeRedisConnection,
  createProducerConnection,
  createWorkerConnection,
  getRedisUrlFromEnv,
} from "./connection";

const mockRedisConnection = createMockRedisConnection();
const mockLogger = createMockLogger();
const MockIORedis = vi.fn<(redisUrl: string, options: RedisOptions) => typeof mockRedisConnection>(
  function MockRedis() {
    return mockRedisConnection;
  }
);

vi.mock("ioredis", () => ({
  default: function MockRedis(...args: Parameters<typeof MockIORedis>) {
    return MockIORedis(...args);
  },
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: (context: unknown, message?: string): void => {
      mockLogger.error(context, message);
    },
    info: (context: unknown, message?: string): void => {
      mockLogger.info(context, message);
    },
    warn: (context: unknown, message?: string): void => {
      mockLogger.warn(context, message);
    },
    debug: (context: unknown, message?: string): void => {
      mockLogger.debug(context, message);
    },
  },
}));

describe("@formbricks/jobs connection helpers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.REDIS_URL;
    delete process.env.REDIS_TLS_CA;
    mockRedisConnection.status = "ready";
  });

  test.each([createProducerConnection, createWorkerConnection])(
    "configures private CA verification on each BullMQ connection factory",
    (createConnection) => {
      process.env.REDIS_TLS_CA = rootCertificates[0];
      createConnection({ redisUrl: "rediss://127.0.0.1:6378" });
      expect(MockIORedis).toHaveBeenCalledWith(
        "rediss://127.0.0.1:6378",
        expect.objectContaining({ tls: { ca: [rootCertificates[0].trim()], rejectUnauthorized: true } })
      );
    }
  );

  test.each([createProducerConnection, createWorkerConnection])(
    "rejects a plaintext downgrade before opening a BullMQ connection",
    (createConnection) => {
      process.env.REDIS_TLS_CA = rootCertificates[0];
      expect(() => createConnection({ redisUrl: "redis://localhost:6379" })).toThrow(
        "REDIS_TLS_CA requires a rediss:// REDIS_URL"
      );
      expect(MockIORedis).not.toHaveBeenCalled();
    }
  );

  test("creates producer connections with fail-fast options", () => {
    createProducerConnection({ redisUrl: "redis://localhost:6379" });

    expect(MockIORedis).toHaveBeenCalledWith(
      "redis://localhost:6379",
      expect.objectContaining({
        connectionName: "formbricks-jobs-producer",
        connectTimeout: 3000,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
      })
    );
    expect(mockRedisConnection.on).toHaveBeenCalledWith("error", expect.any(Function));
  });

  test("identifies the worker connection without logging Redis error details", () => {
    createWorkerConnection({ redisUrl: "redis://localhost:6379" });
    const listener = mockRedisConnection.on.mock.calls.find(([event]) => event === "error")?.[1];

    listener?.(new Error("private connection detail"));

    expect(mockLogger.error).toHaveBeenCalledWith(
      {
        label: "worker",
        errName: "Error",
        errStack: expect.not.stringContaining("private connection detail") as string,
      },
      "BullMQ Redis connection error"
    );
  });

  describe("producer idle heartbeat", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const getEndHandler = (): (() => void) => {
      const registration = mockRedisConnection.once.mock.calls.find(([event]) => event === "end");
      if (!registration) throw new Error("producer connection registered no end handler");
      return registration[1];
    };

    test("pings an idle producer connection well inside a managed Redis idle timeout", async () => {
      createProducerConnection({ redisUrl: "redis://localhost:6379" });

      await vi.advanceTimersByTimeAsync(PRODUCER_HEARTBEAT_INTERVAL_MS - 1);
      expect(mockRedisConnection.ping).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(mockRedisConnection.ping).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(PRODUCER_HEARTBEAT_INTERVAL_MS);
      expect(mockRedisConnection.ping).toHaveBeenCalledTimes(2);

      // Azure Cache for Redis reaps connections idle for 10 minutes; the heartbeat has to land before that.
      expect(PRODUCER_HEARTBEAT_INTERVAL_MS).toBeLessThan(10 * 60 * 1000);
    });

    test("skips the ping while the producer connection is not ready", async () => {
      createProducerConnection({ redisUrl: "redis://localhost:6379", heartbeatIntervalMs: 1000 });
      mockRedisConnection.status = "reconnecting";

      await vi.advanceTimersByTimeAsync(1000);
      expect(mockRedisConnection.ping).not.toHaveBeenCalled();

      mockRedisConnection.status = "ready";
      await vi.advanceTimersByTimeAsync(1000);
      expect(mockRedisConnection.ping).toHaveBeenCalledTimes(1);
    });

    test("stops the heartbeat once the producer connection has ended", async () => {
      createProducerConnection({ redisUrl: "redis://localhost:6379", heartbeatIntervalMs: 1000 });

      await vi.advanceTimersByTimeAsync(1000);
      expect(mockRedisConnection.ping).toHaveBeenCalledTimes(1);

      getEndHandler()();
      await vi.advanceTimersByTimeAsync(5000);
      expect(mockRedisConnection.ping).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    test("stops the heartbeat when a reconnecting producer connection is closed", async () => {
      // ioredis emits no "end" when disconnect() lands while it waits to reconnect, so the close helper
      // has to stop the heartbeat itself.
      const connection = createProducerConnection({
        redisUrl: "redis://localhost:6379",
        heartbeatIntervalMs: 1000,
      });
      mockRedisConnection.status = "reconnecting";

      await closeRedisConnection(connection);

      expect(mockRedisConnection.disconnect).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    test("logs a failed heartbeat instead of rejecting unhandled", async () => {
      const pingError = new Error("Connection is closed.");
      mockRedisConnection.ping.mockRejectedValueOnce(pingError);
      createProducerConnection({ redisUrl: "redis://localhost:6379", heartbeatIntervalMs: 1000 });

      await vi.advanceTimersByTimeAsync(1000);

      expect(mockLogger.warn).toHaveBeenCalledWith(
        { errName: "Error", errStack: expect.any(String) as string, label: "producer" },
        "BullMQ Redis heartbeat failed"
      );
    });

    test("leaves the worker connection without a heartbeat", async () => {
      createWorkerConnection({ redisUrl: "redis://localhost:6379" });

      await vi.advanceTimersByTimeAsync(PRODUCER_HEARTBEAT_INTERVAL_MS * 2);
      expect(mockRedisConnection.ping).not.toHaveBeenCalled();
    });
  });

  test("creates worker connections with blocking-safe options", () => {
    createWorkerConnection({ redisUrl: "redis://localhost:6379" });

    expect(MockIORedis).toHaveBeenCalledWith(
      "redis://localhost:6379",
      expect.objectContaining({
        connectionName: "formbricks-jobs-worker",
        connectTimeout: 3000,
        maxRetriesPerRequest: null,
      })
    );
    expect(mockRedisConnection.on).toHaveBeenCalledWith("error", expect.any(Function));
  });

  test("reads REDIS_URL from the environment", () => {
    process.env.REDIS_URL = "redis://localhost:6379";

    expect(getRedisUrlFromEnv()).toBe("redis://localhost:6379");
  });

  test("throws when REDIS_URL is missing", () => {
    expect(() => getRedisUrlFromEnv()).toThrow("REDIS_URL is required for BullMQ");
  });

  test("throws when REDIS_URL is malformed", () => {
    process.env.REDIS_URL = "not-a-url";

    expect(() => getRedisUrlFromEnv()).toThrow("REDIS_URL must be a valid URL for BullMQ");
  });

  test("quits an active Redis connection", async () => {
    await closeRedisConnection({
      quit: mockRedisConnection.quit.mockResolvedValue(undefined),
      disconnect: mockRedisConnection.disconnect,
      status: "ready",
    } as unknown as IORedis);

    expect(mockRedisConnection.quit).toHaveBeenCalledTimes(1);
    expect(mockRedisConnection.disconnect).not.toHaveBeenCalled();
  });

  test("disconnects a non-ready Redis connection", async () => {
    await closeRedisConnection({
      quit: mockRedisConnection.quit,
      disconnect: mockRedisConnection.disconnect,
      status: "connecting",
    } as unknown as IORedis);

    expect(mockRedisConnection.quit).not.toHaveBeenCalled();
    expect(mockRedisConnection.disconnect).toHaveBeenCalledTimes(1);
  });
});
