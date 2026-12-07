import { Queue } from "bullmq";
import type IORedis from "ioredis";
import { afterEach, describe, expect, test } from "vitest";
import { startRedisProxy } from "../test/__fixtures__/redis-proxy";
import { closeRedisConnection, createProducerConnection } from "./connection";

const redisUrl = process.env.REDIS_URL;
// The proxy reaps connections idle this long, as a Redis with `timeout 1` would.
const IDLE_TIMEOUT_MS = 1000;

describe.skipIf(!redisUrl)("BullMQ producer connection against an idle timeout", () => {
  let cleanup: (() => Promise<void>)[] = [];

  afterEach(async () => {
    // Run every step even when one rejects, so a failed obliterate still closes the connection and proxy.
    const steps = cleanup.reverse();
    cleanup = [];
    const failures: unknown[] = [];
    for (const step of steps) {
      try {
        await step();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) throw new AggregateError(failures, "Idle-timeout test cleanup failed");
  });

  test("stays connected through idle periods and enqueues without a reconnect", async () => {
    const proxy = await startRedisProxy(new URL(redisUrl as string), { idleTimeoutMs: IDLE_TIMEOUT_MS });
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
      try {
        await queue.obliterate({ force: true });
      } finally {
        await queue.close();
      }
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
