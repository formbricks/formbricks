import { Queue } from "bullmq";
import type IORedis from "ioredis";
import { type Server, type Socket, connect as connectTcp, createServer } from "node:net";
import { afterEach, describe, expect, test } from "vitest";
import { closeRedisConnection, createProducerConnection } from "./connection";

/**
 * A TCP proxy in front of Redis that closes any connection idle for `idleTimeoutMs`, as Redis does with
 * `timeout` set and as managed Redis services and their load balancers do. It stands in for the server
 * setting so this suite needs no `CONFIG SET`, which would reach every other client of the shared Redis.
 */
const startIdleReapingProxy = async (
  target: URL,
  idleTimeoutMs: number
): Promise<{ close: () => Promise<void>; reapedConnections: () => number; url: string }> => {
  const sockets = new Set<Socket>();
  let reaped = 0;
  const server: Server = createServer((client) => {
    const upstream = connectTcp(Number(target.port || 6379), target.hostname);
    client.setTimeout(idleTimeoutMs, () => {
      reaped += 1;
      client.destroy();
      upstream.destroy();
    });
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("error", () => undefined);
      socket.on("close", () => {
        sockets.delete(socket);
        client.destroy();
        upstream.destroy();
      });
    }
    client.pipe(upstream);
    upstream.pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Idle-reaping proxy did not bind a port");

  const proxied = new URL(target.toString());
  proxied.hostname = "127.0.0.1";
  proxied.port = String(address.port);

  return {
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
    reapedConnections: () => reaped,
    url: proxied.toString(),
  };
};

const redisUrl = process.env.REDIS_URL;
const IDLE_TIMEOUT_MS = 1000;

describe.skipIf(!redisUrl)("BullMQ producer connection against an idle timeout", () => {
  let cleanup: (() => Promise<void>)[] = [];

  afterEach(async () => {
    for (const step of cleanup.reverse()) await step();
    cleanup = [];
  });

  test("stays connected through idle periods and enqueues without a reconnect", async () => {
    const proxy = await startIdleReapingProxy(new URL(redisUrl as string), IDLE_TIMEOUT_MS);
    cleanup.push(proxy.close);
    const connection: IORedis = createProducerConnection({
      redisUrl: proxy.url,
      connectionName: "formbricks-jobs-producer-idle-test",
      heartbeatIntervalMs: IDLE_TIMEOUT_MS / 4,
    });
    cleanup.push(() => closeRedisConnection(connection));
    const queue = new Queue("producer-idle-heartbeat", {
      connection,
      prefix: `formbricks-jobs-idle-test-${process.pid}`,
    });
    cleanup.push(async () => {
      await queue.obliterate({ force: true });
      await queue.close();
    });
    await queue.waitUntilReady();

    let drops = 0;
    connection.on("close", () => {
      drops += 1;
    });

    // Idle well past the timeout twice, enqueueing after each idle stretch.
    for (let round = 0; round < 2; round++) {
      await new Promise((resolve) => setTimeout(resolve, IDLE_TIMEOUT_MS * 2.5));
      await expect(queue.add("idle-probe", { round })).resolves.toMatchObject({ name: "idle-probe" });
    }

    expect(proxy.reapedConnections()).toBe(0);
    expect(drops).toBe(0);
    expect(connection.status).toBe("ready");
  }, 15_000);
});
