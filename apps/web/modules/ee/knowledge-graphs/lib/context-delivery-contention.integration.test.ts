import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { afterAll, afterEach, beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { createHubClient } from "@formbricks/hub";
import { resetDb } from "@/integration/reset-db";
import { fetchHubWithContextLimit } from "@/modules/hub/context-response-limit";
import { drainTaxonomyContextDeliveries } from "./context-delivery";
import {
  claimTaxonomyContextDelivery,
  takeTaxonomyContextDeliveryCandidates,
} from "./context-delivery-repository";
import { createKnowledgeGraph } from "./service";

const closers: (() => Promise<void>)[] = [];
beforeEach(resetDb);
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});
afterAll(resetDb);
const fixture = async () => {
  const org = await prisma.organization.create({ data: { name: "Context source contention" } });
  const dataset = await prisma.feedbackDirectory.create({
    data: { organizationId: org.id, name: "Feedback" },
  });
  return { org, dataset, candidate: { organizationId: org.id, datasetId: dataset.id } };
};
const receiver = async (handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>) => {
  const server = createServer((req, res) => {
    void handler(req, res).catch(() => {
      res.writeHead(500);
      res.end();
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

test.each(["organization", "dataset"] as const)(
  "a %s writer freezes its committed source, not the older visible revision",
  async (boundary) => {
    const f = await fixture();
    const replacement = await createKnowledgeGraph(f.org.id, {
      name: "Replacement",
      idempotencyKey: crypto.randomUUID(),
    });
    const locked = Promise.withResolvers<number>();
    const release = Promise.withResolvers<void>();
    const writer = prisma.$transaction(async (tx) => {
      if (boundary === "organization") {
        await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id"=${f.org.id} FOR UPDATE`;
        await tx.knowledgeGraph.update({
          where: { id: f.dataset.knowledgeGraphId },
          data: { revision: { increment: 1 }, name: "Committed revision" },
        });
      } else {
        await tx.$queryRaw`SELECT "id" FROM "FeedbackDirectory" WHERE "id"=${f.dataset.id} FOR UPDATE`;
        await tx.feedbackDirectory.update({
          where: { id: f.dataset.id },
          data: { knowledgeGraphId: replacement.id },
        });
      }
      const [connection] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      locked.resolve(connection.pid);
      await release.promise;
    });
    const pid = await locked.promise;
    let completed = false;
    const delivery = claimTaxonomyContextDelivery(f.candidate).then((value) => {
      completed = true;
      return value;
    });
    try {
      await expect
        .poll(
          async () => {
            const [state] = await prisma.$queryRaw<
              { waiting: boolean }[]
            >`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE ${pid}=ANY(pg_blocking_pids(pid)) AND wait_event_type='Lock') AS waiting`;
            return completed || state.waiting;
          },
          { timeout: 2000 }
        )
        .toBe(true);
    } finally {
      release.resolve();
      await writer;
    }
    expect(await delivery).toMatchObject({
      graphId: boundary === "organization" ? f.dataset.knowledgeGraphId : replacement.id,
      graphRevision: boundary === "organization" ? 2 : 1,
      version: 2,
    });
  }
);

test("a receipt held by another worker is skipped rather than claimed after waiting", async () => {
  const f = await fixture();
  const locked = Promise.withResolvers<number>();
  const release = Promise.withResolvers<void>();
  const owner = prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "feedbackDirectoryId" FROM "TaxonomyContextDelivery" WHERE "feedbackDirectoryId"=${f.dataset.id} FOR UPDATE`;
    const [connection] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    locked.resolve(connection.pid);
    await release.promise;
  });
  const pid = await locked.promise;
  let completed = false;
  const delivery = claimTaxonomyContextDelivery(f.candidate).then((value) => {
    completed = true;
    return value;
  });
  try {
    await expect
      .poll(
        async () => {
          const [state] = await prisma.$queryRaw<
            { waiting: boolean }[]
          >`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE ${pid}=ANY(pg_blocking_pids(pid)) AND wait_event_type='Lock') AS waiting`;
          return completed || state.waiting;
        },
        { timeout: 2000 }
      )
      .toBe(true);
  } finally {
    release.resolve();
    await owner;
  }
  expect(await delivery).toBeNull();
});

test("repair reserves four slots and reaches every stale receipt without advancing past an unclaimed repair", async () => {
  const f = await fixture();
  await prisma.feedbackDirectory.createMany({
    data: Array.from({ length: 11 }, (_, i) => ({ organizationId: f.org.id, name: `Dataset ${i}` })),
  });
  await prisma.$executeRaw`UPDATE "TaxonomyContextDelivery" SET "appliedVersion"="desiredVersion", "desiredGraphRevision"=2`;
  const seen = new Set<string>();
  for (let tick = 0; tick < 3; tick++) {
    const candidates = await takeTaxonomyContextDeliveryCandidates();
    expect(candidates).toHaveLength(4);
    for (const candidate of candidates) {
      expect(seen.has(candidate.datasetId)).toBe(false);
      seen.add(candidate.datasetId);
      expect(await claimTaxonomyContextDelivery(candidate)).toMatchObject({ graphRevision: 1, version: 2 });
    }
  }
  expect(seen.size).toBe(12);
});

test("an invalid immutable source never reaches HTTP and preserves business state for repair", async () => {
  const f = await fixture();
  await prisma.$executeRaw`UPDATE "KnowledgeGraphRevision" SET "document"='{"schemaVersion":1,"sections":[],"unexpected":true}'::jsonb WHERE "graphId"=${f.dataset.knowledgeGraphId}`;
  let requests = 0;
  const client = await receiver((_req, res) => {
    requests++;
    res.writeHead(500);
    res.end();
    return Promise.resolve();
  });
  expect(await drainTaxonomyContextDeliveries({ client })).toEqual({ delivered: 0, failed: 1 });
  expect(requests).toBe(0);
  expect(
    await prisma.taxonomyContextDelivery.findUniqueOrThrow({ where: { feedbackDirectoryId: f.dataset.id } })
  ).toMatchObject({ appliedVersion: 0, lastFailureCategory: "invalid_source_context" });
  expect(await prisma.feedbackDirectory.count()).toBe(1);
});
