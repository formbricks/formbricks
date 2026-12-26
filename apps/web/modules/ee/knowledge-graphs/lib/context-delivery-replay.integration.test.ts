import { acknowledgement, readPayload, reply } from "./__mocks__/context-receiver";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, afterEach, beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { createHubClient } from "@formbricks/hub";
import { resetDb } from "@/integration/reset-db";
import { fetchHubWithContextLimit } from "@/modules/hub/context-response-limit";
import { drainTaxonomyContextDeliveries } from "./context-delivery";
import { CONTEXT_DELIVERY_LIMITS } from "./context-delivery-repository";
import { getKnowledgeGraph, updateKnowledgeGraph } from "./service";

const closeServers: (() => Promise<void>)[] = [];
beforeEach(resetDb);
afterAll(resetDb);
afterEach(async () => {
  await Promise.all(closeServers.splice(0).map((close) => close()));
});
const fixture = async () => {
  const org = await prisma.organization.create({ data: { name: "Context replay" } });
  const dataset = await prisma.feedbackDirectory.create({
    data: { organizationId: org.id, name: "Dataset" },
  });
  const read = () =>
    prisma.taxonomyContextDelivery.findUniqueOrThrow({ where: { feedbackDirectoryId: dataset.id } });
  return { org, dataset, read };
};
const receiver = async (
  handler: (request: IncomingMessage, response: ServerResponse) => Promise<void>,
  maxRetries = 0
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
  if (!address || typeof address === "string") throw new Error("Missing address");
  return createHubClient({
    apiKey: "independent-context-key",
    baseUrl: `http://127.0.0.1:${address.port}`,
    maxRetries,
    fetch: fetchHubWithContextLimit,
  });
};

test.each(["section", "item"])("rejects an ACK whose %s name was changed before validation", async (kind) => {
  const f = await fixture();
  const graph = await getKnowledgeGraph(f.org.id, f.dataset.knowledgeGraphId);
  if (!graph) throw new Error("Missing graph");
  await updateKnowledgeGraph(f.org.id, graph.id, {
    expectedUpdatedAt: graph.updatedAt.toISOString(),
    document: {
      schemaVersion: 1,
      sections: [
        {
          id: "section",
          name: "Business",
          description: "",
          items: [{ id: "item", name: "Checkout", description: "" }],
        },
      ],
    },
  });
  const client = await receiver(async (request, response) => {
    const payload = await readPayload(request);
    const ack = acknowledgement(payload);
    if (kind === "section") ack.document.sections[0].name = " \tBusiness\n";
    else ack.document.sections[0].items[0].name = " \tCheckout\n";
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(ack));
  });
  expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 0, failed: 1 });
  expect(await f.read()).toMatchObject({
    appliedVersion: 0,
    lastFailureCategory: "invalid_acknowledgement",
  });
});

test("replays exactly the accepted configuration after the HTTP acknowledgement is lost", async () => {
  const f = await fixture();
  const payloads: unknown[] = [];
  const client = await receiver(async (request, response) => {
    const payload = await readPayload(request);
    payloads.push(payload);
    if (payloads.length === 1) {
      response.destroy();
      return;
    }
    reply(response, payload);
  });
  expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 0, failed: 1 });
  expect(await f.read()).toMatchObject({ desiredVersion: 1, appliedVersion: 0, attempts: 1 });
  await prisma.taxonomyContextDelivery.update({
    where: { feedbackDirectoryId: f.dataset.id },
    data: { nextAttemptAt: new Date(0) },
  });
  expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 1, failed: 0 });
  expect(payloads).toHaveLength(2);
  expect(payloads[1]).toEqual(payloads[0]);
  expect(await f.read()).toMatchObject({ desiredVersion: 1, appliedVersion: 1, attempts: 0 });
});

test("ignores an expired response then safely redelivers through HTTP", async () => {
  const f = await fixture();
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const payloads: unknown[] = [];
  const client = await receiver(async (request, response) => {
    const payload = await readPayload(request);
    payloads.push(payload);
    arrived.resolve();
    await release.promise;
    reply(response, payload);
  });
  const pending = drainTaxonomyContextDeliveries({ client });
  await arrived.promise;
  const first = await f.read();
  await prisma.$executeRaw`UPDATE "TaxonomyContextDelivery" SET "leaseExpiresAt"=clock_timestamp()-interval '1 second' WHERE "feedbackDirectoryId"=${f.dataset.id}`;
  release.resolve();
  expect(await pending).toEqual({ delivered: 0, failed: 0 });
  expect(await f.read()).toMatchObject({ appliedVersion: 0, leaseToken: first.leaseToken });
  expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 1, failed: 0 });
  expect(payloads[1]).toEqual(payloads[0]);
  expect(await f.read()).toMatchObject({ appliedVersion: 1, leaseToken: null });
});

test("acknowledges the dispatched immutable document while a real source edit is in flight", async () => {
  const f = await fixture();
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const payloads: Awaited<ReturnType<typeof readPayload>>[] = [];
  const client = await receiver(async (request, response) => {
    const payload = await readPayload(request);
    payloads.push(payload);
    arrived.resolve();
    await release.promise;
    reply(response, payload);
  });
  const pending = drainTaxonomyContextDeliveries({ client });
  await arrived.promise;
  const graph = await getKnowledgeGraph(f.org.id, f.dataset.knowledgeGraphId);
  if (!graph) throw new Error("Missing graph");
  const document = {
    schemaVersion: 1,
    sections: [{ id: "business", name: "Business", description: "New context", items: [] }],
  };
  await updateKnowledgeGraph(f.org.id, graph.id, {
    expectedUpdatedAt: graph.updatedAt.toISOString(),
    document,
  });
  release.resolve();
  expect(await pending).toEqual({ delivered: 1, failed: 0 });
  expect(await f.read()).toMatchObject({ desiredVersion: 2, appliedVersion: 1, appliedGraphRevision: 1 });
  expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 1, failed: 0 });
  expect(payloads[0].document).toEqual({ schemaVersion: 1, sections: [] });
  expect(payloads[1].document).toEqual(document);
  expect(await f.read()).toMatchObject({ desiredVersion: 2, appliedVersion: 2, appliedGraphRevision: 2 });
});

// The delivery's one deadline (CONTEXT_DELIVERY_LIMITS.httpTimeoutMs, 15 s) covers the SDK's retry wait
// and the retried response together. The test shortens it to 3 s so that it does not wait 15 s for
// nothing: after the 1-second Retry-After, a response 2.5 s into the retry is past a deadline that spans
// both, and would be well inside one that started again with the retry.
test("HTTP deadline includes real SDK retry delay and later response processing", async () => {
  const f = await fixture();
  const limits = CONTEXT_DELIVERY_LIMITS as { httpTimeoutMs: number };
  const productionTimeoutMs = limits.httpTimeoutMs;
  limits.httpTimeoutMs = 3_000;
  try {
    let requests = 0;
    const client = await receiver(async (request, response) => {
      const payload = await readPayload(request);
      requests++;
      if (requests === 1) {
        response.writeHead(503, { "Content-Type": "application/problem+json", "Retry-After": "1" });
        response.end(JSON.stringify({ detail: "Retry later" }));
        return;
      }
      await delay(2_500);
      reply(response, payload);
    }, 1);
    expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 0, failed: 1 });
    expect(requests).toBe(2);
    expect(await f.read()).toMatchObject({ appliedVersion: 0, attempts: 1 });
  } finally {
    limits.httpTimeoutMs = productionTimeoutMs;
  }
});
