import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { createHubClient } from "@formbricks/hub";
import { startJobsRuntime } from "@formbricks/jobs";
import { logger } from "@formbricks/logger";
import { resetDb } from "@/integration/reset-db";
import { env } from "@/lib/env";
import { fetchHubWithContextLimit } from "@/modules/hub/context-response-limit";
import { getHubClient } from "@/modules/hub/hub-client";
import { drainTaxonomyContextDeliveries } from "./context-delivery";
import { updateKnowledgeGraph } from "./service";

const closeServers: (() => Promise<void>)[] = [];
beforeEach(async () => {
  await resetDb();
});

test("the registered recurring delivery handler processes a dataset through a real dedicated BullMQ worker", async () => {
  const { RECURRING_JOB_REGISTRATIONS, getJobHandlerOverrides } =
    await import("@/lib/jobs/recurring-registrations");
  const registration = RECURRING_JOB_REGISTRATIONS.find(
    (item) => item.job.name === "taxonomy-context.deliver"
  );
  expect(registration).toBeDefined();
  if (!registration) throw new Error("Context delivery is not registered");
  expect(registration.schedule).toEqual({ everyMs: 5000, kind: "every" });
  expect(registration.requiresReleaseActivation).toBe(true);
  const org = await prisma.organization.create({ data: { name: "Runtime context" } });
  const dataset = await prisma.feedbackDirectory.create({
    data: { organizationId: org.id, name: "Feedback" },
  });
  const receiver = await startReceiver(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const payload: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof payload !== "object" || payload === null) throw new Error("Missing context payload");
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        ...payload,
        content_hash: createHash("sha256").update('{"schemaVersion":1,"sections":[]}').digest("hex"),
        updated_at: "2026-12-07T00:00:00Z",
      })
    );
  });
  const client = getHubClient();
  if (!client) throw new Error("Native Hub credential is required for this integration journey");
  const redisUrl = env.REDIS_URL;
  if (!redisUrl) throw new Error("Native Redis is required for this integration journey");
  const originalConfig = client.getConfig();
  client.setConfig({ baseUrl: receiver.getConfig().baseUrl, auth: () => "context-native-credential" });
  try {
    const runtime = await startJobsRuntime({
      redisUrl,
      prefix: `{formbricks:context-it-${randomUUID()}}`,
      workerCount: 1,
      concurrency: 1,
      jobHandlerOverrides: getJobHandlerOverrides(),
    });
    try {
      const dedicated = Object.entries(runtime.queues).find(([name]) => name === "taxonomy-context");
      expect(dedicated).toBeDefined();
      if (!dedicated) throw new Error("Context job is sharing another queue");
      const job = await dedicated[1].add(registration.job.name, { scope: "global" });
      await expect
        .poll(
          async () =>
            (
              await prisma.taxonomyContextDelivery.findUniqueOrThrow({
                where: { feedbackDirectoryId: dataset.id },
              })
            ).appliedVersion,
          { timeout: 5000 }
        )
        .toBe(1);
      await expect.poll(() => job.getState(), { timeout: 5000 }).toBe("completed");
    } finally {
      try {
        await Promise.all(Object.values(runtime.queues).map((queue) => queue.obliterate({ force: true })));
      } finally {
        await runtime.close();
      }
    }
  } finally {
    client.setConfig(originalConfig);
  }
});
afterEach(async () => {
  await Promise.all(closeServers.splice(0).map((close) => close()));
});

const startReceiver = async (
  handler: (request: IncomingMessage, response: ServerResponse) => Promise<void>
) => {
  const server = createServer((request, response) => {
    void handler(request, response).catch(() => {
      response.writeHead(500);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closeServers.push(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      })
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing context receiver address");
  return createHubClient({
    apiKey: "context-native-credential",
    baseUrl: `http://127.0.0.1:${address.port}`,
    maxRetries: 0,
    fetch: fetchHubWithContextLimit,
  });
};

test("a valid near-limit context acknowledges successfully when Hub HTML-escapes its JSON response", async () => {
  const org = await prisma.organization.create({ data: { name: "Escaped context" } });
  const dataset = await prisma.feedbackDirectory.create({
    data: { organizationId: org.id, name: "Feedback" },
  });
  const graph = await prisma.knowledgeGraph.findUniqueOrThrow({ where: { id: dataset.knowledgeGraphId } });
  const document = {
    schemaVersion: 1,
    sections: [
      {
        id: "section",
        name: "Context",
        description: "",
        items: Array.from({ length: 30 }, (_, index) => ({
          id: `item-${index}`,
          name: "Product",
          description: "<".repeat(8000),
        })),
      },
    ],
  };
  await updateKnowledgeGraph(org.id, graph.id, {
    expectedUpdatedAt: graph.updatedAt.toISOString(),
    document,
  });
  const client = await startReceiver(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    response.writeHead(200, { "Content-Type": "application/json" });
    const acknowledgement = JSON.stringify({
      ...payload,
      content_hash: createHash("sha256").update(JSON.stringify(payload.document)).digest("hex"),
      updated_at: "2026-12-07T00:00:00Z",
    }).replaceAll("<", "\\u003c");
    expect(Buffer.byteLength(acknowledgement)).toBeGreaterThan(1_048_576);
    response.end(acknowledgement);
  });
  expect(await drainTaxonomyContextDeliveries({ client })).toMatchObject({ delivered: 1, failed: 0 });
  expect(
    await prisma.taxonomyContextDelivery.findUniqueOrThrow({ where: { feedbackDirectoryId: dataset.id } })
  ).toMatchObject({ appliedVersion: 2, appliedGraphRevision: 2 });
});

test.each([
  { label: "foreign dataset", fields: { tenant_id: "foreign-dataset" } },
  { label: "different configuration", fields: { configuration_revision: 2 } },
  { label: "different graph", fields: { graph_id: "foreign-graph" } },
  { label: "different graph revision", fields: { graph_revision: 2 } },
  {
    label: "different document",
    fields: {
      document: { schemaVersion: 1, sections: [{ id: "other", name: "Other", description: "", items: [] }] },
    },
  },
  { label: "different hash", fields: { content_hash: "0".repeat(64) } },
  { label: "invalid timestamp", fields: { updated_at: "not-a-timestamp" } },
  { label: "unknown property", fields: { unexpected: true } },
])("a $label acknowledgement cannot mark undelivered context applied", async ({ fields }) => {
  const org = await prisma.organization.create({ data: { name: "Acknowledgement guards" } });
  const dataset = await prisma.feedbackDirectory.create({
    data: { organizationId: org.id, name: "Feedback" },
  });
  const client = await startReceiver((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        tenant_id: dataset.id,
        configuration_revision: 1,
        graph_id: dataset.knowledgeGraphId,
        graph_revision: 1,
        document: { schemaVersion: 1, sections: [] },
        content_hash: createHash("sha256").update('{"schemaVersion":1,"sections":[]}').digest("hex"),
        updated_at: "2026-12-07T00:00:00Z",
        ...fields,
      })
    );
    return Promise.resolve();
  });
  expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 0, failed: 1 });
  expect(
    await prisma.taxonomyContextDelivery.findUniqueOrThrow({ where: { feedbackDirectoryId: dataset.id } })
  ).toMatchObject({
    desiredVersion: 1,
    appliedVersion: 0,
    appliedGraphId: null,
    attempts: 1,
    lastFailureCategory: "invalid_acknowledgement",
    leaseToken: null,
  });
});

test("missing Hub configuration leaves source edits committed and retries without inventing an applied context", async () => {
  const org = await prisma.organization.create({ data: { name: "Unconfigured Hub" } });
  const dataset = await prisma.feedbackDirectory.create({
    data: { organizationId: org.id, name: "Feedback" },
  });
  expect(await drainTaxonomyContextDeliveries({ client: null })).toEqual({ delivered: 0, failed: 1 });
  expect(
    await prisma.taxonomyContextDelivery.findUniqueOrThrow({ where: { feedbackDirectoryId: dataset.id } })
  ).toMatchObject({ desiredVersion: 1, appliedVersion: 0, lastFailureCategory: "hub_not_configured" });
  expect(await drainTaxonomyContextDeliveries({ client: null })).toEqual({ delivered: 0, failed: 0 });
});

test("delivery bounds each tick and its HTTP concurrency, then resumes the remaining datasets", async () => {
  const org = await prisma.organization.create({ data: { name: "Delivery capacity" } });
  await prisma.feedbackDirectory.createMany({
    data: Array.from({ length: 25 }, (_, index) => ({ organizationId: org.id, name: `Feedback ${index}` })),
  });
  let active = 0;
  let peak = 0;
  let received = 0;
  const client = await startReceiver(async (request, response) => {
    active++;
    peak = Math.max(peak, active);
    received++;
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    await delay(25);
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        ...payload,
        content_hash: createHash("sha256").update('{"schemaVersion":1,"sections":[]}').digest("hex"),
        updated_at: "2026-12-07T00:00:00Z",
      })
    );
    active--;
  });
  expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 20, failed: 0 });
  expect(peak).toBe(4);
  expect(received).toBe(20);
  expect(await prisma.taxonomyContextDelivery.count({ where: { appliedVersion: 0 } })).toBe(5);
  expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 5, failed: 0 });
  expect(received).toBe(25);
  expect(peak).toBe(4);
});

test("a tick starts no new deliveries after its work budget and a later tick resumes the unclaimed work", async () => {
  const org = await prisma.organization.create({ data: { name: "Resumable delivery budget" } });
  await prisma.feedbackDirectory.createMany({
    data: Array.from({ length: 10 }, (_, index) => ({ organizationId: org.id, name: `Feedback ${index}` })),
  });
  let now = Date.now();
  const client = await startReceiver(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    now += 46_000;
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        ...payload,
        content_hash: createHash("sha256").update('{"schemaVersion":1,"sections":[]}').digest("hex"),
        updated_at: "2026-12-07T00:00:00Z",
      })
    );
  });
  const delivered = (await drainTaxonomyContextDeliveries({ client, clock: () => now })).delivered;
  expect(delivered).toBeGreaterThan(0);
  expect(delivered).toBeLessThanOrEqual(4);
  expect(await prisma.taxonomyContextDelivery.count({ where: { leaseToken: { not: null } } })).toBe(0);
  expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 10 - delivered, failed: 0 });
});

test.each([
  [401, "hub_unauthorized"],
  [403, "hub_unauthorized"],
  [409, "context_conflict"],
  [429, "hub_unavailable"],
  [500, "hub_unavailable"],
  [503, "hub_unavailable"],
] as const)(
  "HTTP %i remains retryable with safe %s diagnostics and preserves source context",
  async (status, category) => {
    const org = await prisma.organization.create({ data: { name: "Failure diagnostics" } });
    const dataset = await prisma.feedbackDirectory.create({
      data: { organizationId: org.id, name: "Feedback" },
    });
    const graph = await prisma.knowledgeGraph.findUniqueOrThrow({ where: { id: dataset.knowledgeGraphId } });
    const canary = "PRIVATE_CONTEXT_CONTENT_NOT_FOR_LOGS";
    await updateKnowledgeGraph(org.id, graph.id, {
      expectedUpdatedAt: graph.updatedAt.toISOString(),
      document: {
        schemaVersion: 1,
        sections: [{ id: "context", name: "Business", description: canary, items: [] }],
      },
    });
    let recover = false;
    const client = await startReceiver(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      response.writeHead(recover ? 200 : status, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify(
          recover
            ? {
                ...payload,
                content_hash: createHash("sha256").update(JSON.stringify(payload.document)).digest("hex"),
                updated_at: "2026-12-07T00:00:00Z",
              }
            : { detail: canary }
        )
      );
    });
    const warnings = vi.spyOn(logger, "warn");
    try {
      expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 0, failed: 1 });
      expect(
        await prisma.taxonomyContextDelivery.findUniqueOrThrow({ where: { feedbackDirectoryId: dataset.id } })
      ).toMatchObject({
        desiredVersion: 2,
        appliedVersion: 0,
        attempts: 1,
        lastFailureCategory: category,
        leaseToken: null,
      });
      const diagnostic = warnings.mock.calls.find(
        ([, message]) => message === "Taxonomy context delivery will retry"
      );
      expect(diagnostic?.[0]).toMatchObject({
        datasetId: dataset.id,
        organizationId: org.id,
        dispatchedVersion: 2,
        desiredVersion: 2,
        appliedVersion: 0,
        category,
        attempts: 1,
      });
      expect(JSON.stringify(warnings.mock.calls)).not.toContain(canary);
      expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 0, failed: 0 });
      recover = true;
      await prisma.taxonomyContextDelivery.update({
        where: { feedbackDirectoryId: dataset.id },
        data: { nextAttemptAt: new Date(0) },
      });
      expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 1, failed: 0 });
      expect(
        await prisma.taxonomyContextDelivery.findUniqueOrThrow({ where: { feedbackDirectoryId: dataset.id } })
      ).toMatchObject({
        desiredVersion: 2,
        appliedVersion: 2,
        appliedGraphRevision: 2,
        attempts: 0,
        lastFailureCategory: null,
      });
    } finally {
      warnings.mockRestore();
    }
  }
);

test("a pending dataset context reaches Hub over authenticated HTTP and acknowledges only its exact snapshot", async () => {
  const org = await prisma.organization.create({ data: { name: "Context delivery" } });
  const dataset = await prisma.feedbackDirectory.create({
    data: { organizationId: org.id, name: "Feedback" },
  });
  const requests: { path: string | undefined; authorization: string | undefined; payload: unknown }[] = [];
  const client = await startReceiver(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    requests.push({ path: request.url, authorization: request.headers.authorization, payload });
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        ...payload,
        content_hash: createHash("sha256").update('{"schemaVersion":1,"sections":[]}').digest("hex"),
        updated_at: "2026-12-07T00:00:00Z",
      })
    );
  });
  expect(await drainTaxonomyContextDeliveries({ client })).toMatchObject({ delivered: 1 });
  expect(requests).toEqual([
    {
      path: "/v1/taxonomy/context",
      authorization: "Bearer context-native-credential",
      payload: {
        tenant_id: dataset.id,
        configuration_revision: 1,
        graph_id: dataset.knowledgeGraphId,
        graph_revision: 1,
        document: { schemaVersion: 1, sections: [] },
      },
    },
  ]);
  expect(
    await prisma.taxonomyContextDelivery.findUniqueOrThrow({ where: { feedbackDirectoryId: dataset.id } })
  ).toMatchObject({
    desiredVersion: 1,
    appliedVersion: 1,
    appliedGraphId: dataset.knowledgeGraphId,
    appliedGraphRevision: 1,
    leaseToken: null,
    lastFailureCategory: null,
  });
  expect(await drainTaxonomyContextDeliveries({ client })).toMatchObject({ delivered: 0 });
  expect(requests).toHaveLength(1);
});
