import { beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import {
  acknowledgeTaxonomyContextDelivery,
  claimTaxonomyContextDelivery,
  failTaxonomyContextDelivery,
  takeTaxonomyContextDeliveryCandidates,
} from "./context-delivery-repository";
import { getKnowledgeGraph, updateKnowledgeGraph } from "./service";

beforeEach(async () => {
  await resetDb();
});
const fixture = async () => {
  const org = await prisma.organization.create({ data: { name: "Context lease" } });
  const dataset = await prisma.feedbackDirectory.create({
    data: { organizationId: org.id, name: "Feedback" },
  });
  const candidate = { organizationId: org.id, datasetId: dataset.id };
  const read = () =>
    prisma.taxonomyContextDelivery.findUniqueOrThrow({ where: { feedbackDirectoryId: dataset.id } });
  const edit = async () => {
    const graph = await getKnowledgeGraph(org.id, dataset.knowledgeGraphId);
    if (!graph) throw new Error("Missing graph");
    return updateKnowledgeGraph(org.id, graph.id, {
      name: `Business ${graph.revision + 1}`,
      expectedUpdatedAt: graph.updatedAt.toISOString(),
    });
  };
  return { org, dataset, candidate, read, edit };
};
const claim = async (candidate: { organizationId: string; datasetId: string }) => {
  const result = await claimTaxonomyContextDelivery(candidate);
  if (!result) throw new Error("Missing delivery claim");
  return result;
};
const hash = "a".repeat(64);

test("overlapping workers get one lease and acknowledge the dispatched revision while a new edit remains pending", async () => {
  const f = await fixture();
  const claims = await Promise.all(
    Array.from({ length: 4 }, () => claimTaxonomyContextDelivery(f.candidate))
  );
  expect(claims.filter(Boolean)).toHaveLength(1);
  const first = claims.find(Boolean);
  if (!first) throw new Error("No lease winner");
  const token = first.token;
  await f.edit();
  expect(await f.read()).toMatchObject({ desiredVersion: 2, appliedVersion: 0, leaseToken: token });
  expect(await claimTaxonomyContextDelivery(f.candidate)).toBeNull();
  expect(await acknowledgeTaxonomyContextDelivery(first, hash)).toBe(true);
  expect(await f.read()).toMatchObject({ desiredVersion: 2, appliedVersion: 1, appliedGraphRevision: 1 });
  expect(await claim(f.candidate)).toMatchObject({ version: 2, graphRevision: 2 });
  expect(await acknowledgeTaxonomyContextDelivery(first, hash)).toBe(false);
});

test("expired and foreign workers cannot acknowledge or fail a live dataset, including before replacement", async () => {
  const f = await fixture();
  const first = await claim(f.candidate);
  const foreign = await prisma.organization.create({ data: { name: "Foreign" } });
  expect(await acknowledgeTaxonomyContextDelivery({ ...first, organizationId: foreign.id }, hash)).toBe(
    false
  );
  expect(
    await failTaxonomyContextDelivery({ ...first, organizationId: foreign.id }, "transport_failure")
  ).toEqual([]);
  await prisma.$executeRaw`UPDATE "TaxonomyContextDelivery" SET "leaseExpiresAt"=clock_timestamp()-interval '1 second'
    WHERE "feedbackDirectoryId"=${f.dataset.id}`;
  expect(await acknowledgeTaxonomyContextDelivery(first, hash)).toBe(false);
  expect(await failTaxonomyContextDelivery(first, "transport_failure")).toEqual([]);
  const retry = await claim(f.candidate);
  expect(retry.token).not.toBe(first.token);
  expect(await acknowledgeTaxonomyContextDelivery(first, hash)).toBe(false);
  expect(await failTaxonomyContextDelivery(first, "transport_failure")).toEqual([]);
  expect(await acknowledgeTaxonomyContextDelivery(retry, hash)).toBe(true);
  expect(await f.read()).toMatchObject({ appliedVersion: 1, attempts: 0 });
});

test("failure backoff belongs to the dispatched configuration and a later edit stays immediately runnable", async () => {
  const f = await fixture();
  const first = await claim(f.candidate);
  await f.edit();
  await failTaxonomyContextDelivery(first, "hub_unavailable");
  expect(await f.read()).toMatchObject({
    desiredVersion: 2,
    appliedVersion: 0,
    attempts: 0,
    lastFailureCategory: null,
    leaseToken: null,
  });
  const second = await claim(f.candidate);
  await failTaxonomyContextDelivery(second, "hub_unavailable");
  expect(await f.read()).toMatchObject({
    desiredVersion: 2,
    appliedVersion: 0,
    attempts: 1,
    lastFailureCategory: "hub_unavailable",
  });
  expect(await claimTaxonomyContextDelivery(f.candidate)).toBeNull();
  expect(await takeTaxonomyContextDeliveryCandidates()).toEqual([]);
  await f.edit();
  expect(await claim(f.candidate)).toMatchObject({ version: 3, graphRevision: 3 });
});

test("retry counters and delays stay bounded without making a dataset permanently terminal", async () => {
  const f = await fixture();
  for (const [attempts, seconds] of [
    [0, 60],
    [1, 120],
    [2, 240],
    [3, 300],
    [30, 300],
  ]) {
    await prisma.taxonomyContextDelivery.update({
      where: { feedbackDirectoryId: f.dataset.id },
      data: { attempts, nextAttemptAt: new Date(0) },
    });
    const delivery = await claim(f.candidate);
    await failTaxonomyContextDelivery(delivery, "hub_unavailable");
    const [row] = await prisma.$queryRaw<{ attempts: number; seconds: number }[]>`
      SELECT "attempts", EXTRACT(EPOCH FROM "nextAttemptAt"-clock_timestamp())::float AS seconds
      FROM "TaxonomyContextDelivery" WHERE "feedbackDirectoryId"=${f.dataset.id}`;
    expect(row.attempts).toBe(Math.min(attempts + 1, 30));
    expect(row.seconds).toBeGreaterThan(seconds - 2);
    // TIMESTAMP(3) can round a stored deadline up by half a millisecond.
    expect(row.seconds).toBeLessThanOrEqual(seconds + 0.001);
  }
});

test("repair reads current source rather than a stale inventory and erased datasets cannot be restored by acknowledgements", async () => {
  const f = await fixture();
  const [oldInventory] = await takeTaxonomyContextDeliveryCandidates();
  await f.edit();
  await prisma.taxonomyContextDelivery.update({
    where: { feedbackDirectoryId: f.dataset.id },
    data: { desiredGraphRevision: 1 },
  });
  const delivery = await claim(oldInventory);
  expect(delivery).toMatchObject({
    version: 3,
    graphRevision: 2,
    document: { schemaVersion: 1, sections: [] },
  });
  await prisma.feedbackDirectory.delete({ where: { id: f.dataset.id } });
  expect(await acknowledgeTaxonomyContextDelivery(delivery, hash)).toBe(false);
  expect(await failTaxonomyContextDelivery(delivery, "transport_failure")).toEqual([]);
  expect(await claimTaxonomyContextDelivery(f.candidate)).toBeNull();
  expect(await prisma.taxonomyContextDelivery.count()).toBe(0);
});

test("a missing durable receipt is recovered from the currently assigned immutable context", async () => {
  const f = await fixture();
  await f.edit();
  await prisma.taxonomyContextDelivery.delete({ where: { feedbackDirectoryId: f.dataset.id } });
  expect(await takeTaxonomyContextDeliveryCandidates()).toEqual([f.candidate]);
  expect(await claim(f.candidate)).toMatchObject({
    graphRevision: 2,
    version: 1,
    document: { schemaVersion: 1, sections: [] },
  });
});

test("a claim waits for an actual source writer and freezes the complete revision committed after its inventory", async () => {
  const f = await fixture();
  const inventory = await takeTaxonomyContextDeliveryCandidates();
  const locked = Promise.withResolvers<number>();
  const release = Promise.withResolvers<void>();
  const document = {
    schemaVersion: 1,
    sections: [{ id: "business", name: "New context", description: "Complete new revision", items: [] }],
  };
  const writer = prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id"=${f.org.id} FOR UPDATE`;
    await tx.knowledgeGraph.update({
      where: { id: f.dataset.knowledgeGraphId },
      data: { revision: { increment: 1 }, document },
    });
    const [connection] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    locked.resolve(connection.pid);
    await release.promise;
  });
  const writerPid = await locked.promise;
  const delivery = claim(inventory[0]);
  try {
    await expect
      .poll(
        async () => {
          const [state] = await prisma.$queryRaw<{ waiting: boolean }[]>`SELECT EXISTS(
        SELECT 1 FROM pg_stat_activity WHERE ${writerPid}=ANY(pg_blocking_pids(pid))
        AND query LIKE '%FROM "Organization"%' AND wait_event_type='Lock') AS waiting`;
          return state.waiting;
        },
        { timeout: 2000 }
      )
      .toBe(true);
  } finally {
    release.resolve();
    await writer;
  }
  expect(await delivery).toMatchObject({ version: 2, graphRevision: 2, document });
});

test("repair walks bounded metadata pages and eventually reaches missing or stale rows beyond the first page", async () => {
  const f = await fixture();
  await prisma.feedbackDirectory.createMany({
    data: Array.from({ length: 239 }, (_, index) => ({ organizationId: f.org.id, name: `Dataset ${index}` })),
  });
  await f.edit();
  const all = await prisma.feedbackDirectory.findMany({ orderBy: { id: "asc" }, select: { id: true } });
  await prisma.$executeRaw`UPDATE "TaxonomyContextDelivery" SET "appliedVersion"="desiredVersion"`;
  const stale = all[238].id;
  const missing = all[239].id;
  await prisma.$executeRaw`UPDATE "TaxonomyContextDelivery" SET "desiredVersion"=1, "appliedVersion"=1, "desiredGraphRevision"=1
    WHERE "feedbackDirectoryId"=${stale}`;
  await prisma.taxonomyContextDelivery.delete({ where: { feedbackDirectoryId: missing } });
  expect(await takeTaxonomyContextDeliveryCandidates()).toEqual([]);
  expect(await prisma.taxonomyContextDeliveryCursor.findUniqueOrThrow({ where: { id: 1 } })).toMatchObject({
    lastDatasetId: all[99].id,
  });
  expect(await takeTaxonomyContextDeliveryCandidates()).toEqual([]);
  expect(await prisma.taxonomyContextDeliveryCursor.findUniqueOrThrow({ where: { id: 1 } })).toMatchObject({
    lastDatasetId: all[199].id,
  });
  expect(await takeTaxonomyContextDeliveryCandidates()).toEqual([
    { organizationId: f.org.id, datasetId: stale },
    { organizationId: f.org.id, datasetId: missing },
  ]);
  expect(await claim({ organizationId: f.org.id, datasetId: stale })).toMatchObject({
    version: 2,
    graphRevision: 2,
  });
  expect(await claim({ organizationId: f.org.id, datasetId: missing })).toMatchObject({
    version: 1,
    graphRevision: 2,
  });
});
