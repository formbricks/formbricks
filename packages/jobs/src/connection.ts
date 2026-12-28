import IORedis, { type RedisOptions } from "ioredis";
import { logger } from "@formbricks/logger";
import { loggableError } from "@formbricks/logger/loggable-error";
import { getRedisTlsOptions } from "@formbricks/redis-config";

export interface JobsConnectionConfig {
  redisUrl: string;
  connectionName?: string;
}

export interface ProducerConnectionConfig extends JobsConnectionConfig {
  /** How often an idle producer connection pings Redis. Tests shorten it; production keeps the default. */
  heartbeatIntervalMs?: number;
}

/**
 * Managed Redis services and their network paths reap idle connections (Azure Cache for Redis documents a
 * 10-minute idle timeout). The node-redis clients ping every 5 minutes through `pingInterval`; ioredis has
 * no such option, so the producer pings by hand on the same cadence.
 */
export const PRODUCER_HEARTBEAT_INTERVAL_MS = 300_000;

const getCommonConnectionOptions = (
  connectionName?: string
): Pick<RedisOptions, "connectionName" | "lazyConnect" | "enableReadyCheck" | "connectTimeout"> => ({
  connectionName,
  lazyConnect: false,
  enableReadyCheck: true,
  connectTimeout: 3000,
});

const addConnectionErrorLogging = (connection: IORedis, label: string): IORedis => {
  connection.on("error", (error) => {
    logger.error({ ...loggableError(error), label }, "BullMQ Redis connection error");
  });

  return connection;
};

/**
 * The producer fails fast (`enableOfflineQueue: false`), so a command sent while it reconnects after an
 * idle drop throws instead of waiting, and a lost `response-pipeline.process` enqueue means that
 * response's webhooks, integrations and follow-up emails never run. Keeping the connection busy stops the
 * drop. Workers need no heartbeat: they hold blocking reads open.
 */
const idleHeartbeats = new WeakMap<IORedis, ReturnType<typeof setInterval>>();

const stopIdleHeartbeat = (connection: IORedis): void => {
  clearInterval(idleHeartbeats.get(connection));
  idleHeartbeats.delete(connection);
};

const addIdleHeartbeat = (connection: IORedis, label: string, intervalMs: number): IORedis => {
  const heartbeat = setInterval(() => {
    if (connection.status !== "ready") {
      return;
    }

    // Best effort: the ping can fail with "Connection is closed." or a command timeout when the socket
    // drops between the status check and the write. The "error" listener reports the drop itself, and the
    // next tick pings again once the connection is ready.
    connection.ping().catch((error: unknown) => {
      logger.warn({ ...loggableError(error), label }, "BullMQ Redis heartbeat failed");
    });
  }, intervalMs);
  heartbeat.unref();
  idleHeartbeats.set(connection, heartbeat);
  // "end" covers a close that ioredis completes itself; closeRedisConnection covers a disconnect while it
  // waits to reconnect, which emits no "end".
  connection.once("end", () => {
    stopIdleHeartbeat(connection);
  });

  return connection;
};

export const createProducerConnection = ({
  redisUrl,
  connectionName = "formbricks-jobs-producer",
  heartbeatIntervalMs = PRODUCER_HEARTBEAT_INTERVAL_MS,
}: ProducerConnectionConfig): IORedis =>
  addIdleHeartbeat(
    addConnectionErrorLogging(
      new IORedis(redisUrl, {
        tls: getRedisTlsOptions(redisUrl, process.env.REDIS_TLS_CA),
        ...getCommonConnectionOptions(connectionName),
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
      }),
      "producer"
    ),
    "producer",
    heartbeatIntervalMs
  );

export const createWorkerConnection = ({
  redisUrl,
  connectionName = "formbricks-jobs-worker",
}: JobsConnectionConfig): IORedis =>
  addConnectionErrorLogging(
    new IORedis(redisUrl, {
      tls: getRedisTlsOptions(redisUrl, process.env.REDIS_TLS_CA),
      ...getCommonConnectionOptions(connectionName),
      maxRetriesPerRequest: null,
    }),
    "worker"
  );

export const getRedisUrlFromEnv = (): string => {
  const redisUrl = process.env.REDIS_URL;

  if (!redisUrl) {
    throw new Error("REDIS_URL is required for BullMQ");
  }

  if (!URL.canParse(redisUrl)) {
    throw new Error("REDIS_URL must be a valid URL for BullMQ");
  }

  return redisUrl;
};

export const closeRedisConnection = async (connection: IORedis): Promise<void> => {
  stopIdleHeartbeat(connection);

  if (connection.status === "end") {
    return;
  }

  if (connection.status !== "ready") {
    connection.disconnect();
    return;
  }

  try {
    await connection.quit();
  } catch {
    connection.disconnect();
  }
};
