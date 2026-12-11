import { createHash } from "node:crypto";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { afterAll, afterEach, beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { createHubClient } from "@formbricks/hub";
import { resetDb } from "@/integration/reset-db";
import { fetchHubWithContextLimit } from "@/modules/hub/context-response-limit";
import { drainTaxonomyContextDeliveries } from "./context-delivery";
import { getKnowledgeGraph, updateKnowledgeGraph } from "./service";

const closers: (() => Promise<void>)[] = [];
beforeEach(resetDb);
afterAll(resetDb);
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});
const fixture = async () => {
  const org = await prisma.organization.create({ data: { name: "Durable retry timing" } });
  const dataset = await prisma.feedbackDirectory.create({
    data: { organizationId: org.id, name: "Feedback" },
  });
  const read = () =>
    prisma.taxonomyContextDelivery.findUniqueOrThrow({ where: { feedbackDirectoryId: dataset.id } });
  const edit = async () => {
    const graph = await getKnowledgeGraph(org.id, dataset.knowledgeGraphId);
    if (!graph) throw new Error("Missing graph");
    return updateKnowledgeGraph(org.id, graph.id, {
      expectedUpdatedAt: graph.updatedAt.toISOString(),
      document: {
        schemaVersion: 1,
        sections: [{ id: "business", name: "Business", description: "Updated", items: [] }],
      },
    });
  };
  return { org, dataset, read, edit };
};
const receiver = async (
  handler: (response: ServerResponse, payload: Awaited<ReturnType<typeof readPayload>>) => Promise<void>
) => {
  const server = createServer((request, response) => {
    void readPayload(request)
      .then((payload) => handler(response, payload))
      .catch(() => {
        response.writeHead(500);
        response.end();
      });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      })
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing receiver address");
  return createHubClient({
    apiKey: "context-native-credential",
    baseUrl: `http://127.0.0.1:${address.port}`,
    maxRetries: 0,
    fetch: fetchHubWithContextLimit,
  });
};
const readPayload = async (request: IncomingMessage) => {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(Buffer.from(part));
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
};
const acknowledge = (response: ServerResponse, payload: Awaited<ReturnType<typeof readPayload>>) => {
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(
    JSON.stringify({
      ...payload,
      content_hash: createHash("sha256").update(JSON.stringify(payload.document)).digest("hex"),
      updated_at: "2026-12-07T00:00:00Z",
    })
  );
};

test.each([
  { status: 429, format: "seconds" },
  { status: 429, format: "date" },
  { status: 503, format: "seconds" },
  { status: 503, format: "date" },
])(
  "HTTP $status persists Retry-After $format beyond the SDK request lifetime",
  async ({ status, format }) => {
    const f = await fixture();
    const earliest = Date.now() + 600_000;
    const header = format === "seconds" ? "600" : new Date(earliest).toUTCString();
    let requests = 0;
    const client = await receiver(async (response) => {
      requests++;
      response.writeHead(status, { "Content-Type": "application/json", "Retry-After": header });
      response.end('{"detail":"temporary capacity"}');
    });
    expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 0, failed: 1 });
    const state = await f.read();
    expect(state.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(earliest - 1000);
    expect(state).toMatchObject({ appliedVersion: 0, attempts: 1, leaseToken: null });
    // A subsequent worker invocation uses the durable time, not an in-memory timer.
    expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 0, failed: 0 });
    expect(requests).toBe(1);
  }
);

test.each(["invalid", "-5", "1.5", "99999999999999999999999999999", "Sun, 06 Nov 1994 08:49:37 GMT", "2"])(
  "an invalid, past or shorter Retry-After %s preserves the local retry backoff",
  async (header) => {
    const f = await fixture();
    const client = await receiver(async (response) => {
      response.writeHead(503, { "Content-Type": "application/json", "Retry-After": header });
      response.end("{}");
    });
    expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 0, failed: 1 });
    const state = await f.read();
    const [timing] = await prisma.$queryRaw<{ remainingMs: number }[]>`
      SELECT EXTRACT(EPOCH FROM "nextAttemptAt" - clock_timestamp())::float * 1000 AS "remainingMs"
      FROM "TaxonomyContextDelivery" WHERE "feedbackDirectoryId"=${f.dataset.id}`;
    expect(timing.remainingMs).toBeGreaterThanOrEqual(59_000);
    // The persisted TIMESTAMP(3) deadline may round up by half a millisecond.
    expect(timing.remainingMs).toBeLessThanOrEqual(60_001);
    expect(state.attempts).toBe(1);
  }
);

test("a Retry-After shorter than the accumulated retry backoff does not shorten it", async () => {
  const f = await fixture();
  await prisma.taxonomyContextDelivery.update({
    where: { feedbackDirectoryId: f.dataset.id },
    data: { attempts: 4 },
  });
  const before = Date.now();
  const client = await receiver(async (response) => {
    response.writeHead(429, { "Content-Type": "application/json", "Retry-After": "120" });
    response.end("{}");
  });
  expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 0, failed: 1 });
  const state = await f.read();
  expect(state.nextAttemptAt.getTime() - before).toBeGreaterThanOrEqual(299_000);
  expect(state.attempts).toBe(5);
});

test("a late throttled failure cannot cool down the newer desired graph revision", async () => {
  const f = await fixture();
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let requests = 0;
  const client = await receiver(async (response, payload) => {
    if (++requests > 1) return acknowledge(response, payload);
    arrived.resolve();
    await release.promise;
    response.writeHead(429, { "Content-Type": "application/json", "Retry-After": "600" });
    response.end("{}");
  });
  const delivery = drainTaxonomyContextDeliveries({ client });
  await arrived.promise;
  try {
    await f.edit();
  } finally {
    release.resolve();
  }
  expect(await delivery).toEqual({ delivered: 0, failed: 1 });
  expect(await f.read()).toMatchObject({
    desiredVersion: 2,
    appliedVersion: 0,
    attempts: 0,
    lastFailureCategory: null,
  });
  expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 1, failed: 0 });
  expect(await f.read()).toMatchObject({ desiredVersion: 2, appliedVersion: 2, attempts: 0 });
});

test("a new graph revision replaces the previous revision's persisted retry cooldown", async () => {
  const f = await fixture();
  let requests = 0;
  const client = await receiver(async (response, payload) => {
    if (++requests > 1) return acknowledge(response, payload);
    response.writeHead(503, { "Content-Type": "application/json", "Retry-After": "600" });
    response.end("{}");
  });
  expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 0, failed: 1 });
  expect((await f.read()).nextAttemptAt.getTime() - Date.now()).toBeGreaterThan(599_000);
  await f.edit();
  expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 1, failed: 0 });
  expect(await f.read()).toMatchObject({ desiredVersion: 2, appliedVersion: 2, attempts: 0 });
});
