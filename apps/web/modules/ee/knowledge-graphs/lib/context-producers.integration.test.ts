import { randomUUID } from "node:crypto";
import { beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { archiveKnowledgeGraph, getKnowledgeGraphArchiveImpact } from "./archive";
import { getKnowledgeGraphGroup, reassignKnowledgeGraphGroup } from "./assignments";
import { createKnowledgeGraph, getKnowledgeGraph, updateKnowledgeGraph } from "./service";

beforeEach(async () => {
  await resetDb();
});

test("graph revisions enqueue every assigned dataset, including detached ones, without advancing no-ops", async () => {
  const org = await prisma.organization.create({ data: { name: "Shared context" } });
  const datasets = await Promise.all(
    ["A", "B", "Detached"].map((name) =>
      prisma.feedbackDirectory.create({ data: { organizationId: org.id, name } })
    )
  );
  const graph = await getKnowledgeGraph(org.id, datasets[0].knowledgeGraphId);
  if (!graph) throw new Error("Missing default graph");
  const request = { name: "Renamed business", expectedUpdatedAt: graph.updatedAt.toISOString() };
  const changed = await updateKnowledgeGraph(org.id, graph.id, request);
  await updateKnowledgeGraph(org.id, graph.id, request);
  await prisma.feedbackDirectory.update({
    where: { id: datasets[0].id },
    data: { knowledgeGraphId: graph.id },
  });
  expect(
    await prisma.taxonomyContextDelivery.findMany({
      select: { desiredVersion: true, desiredGraphId: true, desiredGraphRevision: true },
    })
  ).toEqual(
    Array.from({ length: 3 }, () => ({
      desiredVersion: 2,
      desiredGraphId: graph.id,
      desiredGraphRevision: changed.revision,
    }))
  );
  await expect(
    prisma.$transaction(async (tx) => {
      await tx.knowledgeGraph.update({
        where: { id: graph.id },
        data: { revision: { increment: 1 }, name: "Rolled back" },
      });
      throw new Error("Abort source edit");
    })
  ).rejects.toThrow("Abort source edit");
  expect(await prisma.taxonomyContextDelivery.findMany({ select: { desiredVersion: true } })).toEqual([
    { desiredVersion: 2 },
    { desiredVersion: 2 },
    { desiredVersion: 2 },
  ]);
  await expect(
    prisma.$transaction(async (tx) => {
      await tx.feedbackDirectory.create({ data: { organizationId: org.id, name: "Aborted dataset" } });
      throw new Error("Abort dataset");
    })
  ).rejects.toThrow("Abort dataset");
  expect(await prisma.taxonomyContextDelivery.count()).toBe(3);
});

test("reassignment and archive replacement atomically deliver new identities without altering detached context early", async () => {
  const org = await prisma.organization.create({ data: { name: "Context lifecycle" } });
  const first = await prisma.feedbackDirectory.create({ data: { organizationId: org.id, name: "Shared" } });
  const detached = await prisma.feedbackDirectory.create({
    data: { organizationId: org.id, name: "Detached" },
  });
  const graph = await createKnowledgeGraph(org.id, { name: "Replacement", idempotencyKey: randomUUID() });
  const target = { type: "dataset" as const, id: first.id };
  const group = await getKnowledgeGraphGroup(org.id, target);
  await reassignKnowledgeGraphGroup(org.id, {
    target,
    knowledgeGraphId: graph.id,
    expectedGroupHash: group.hash,
  });
  expect(
    await prisma.taxonomyContextDelivery.findUniqueOrThrow({ where: { feedbackDirectoryId: first.id } })
  ).toMatchObject({
    desiredVersion: 2,
    desiredGraphId: graph.id,
    desiredGraphRevision: 1,
    appliedVersion: 0,
  });
  expect(
    await prisma.taxonomyContextDelivery.findUniqueOrThrow({ where: { feedbackDirectoryId: detached.id } })
  ).toMatchObject({ desiredVersion: 1, desiredGraphId: detached.knowledgeGraphId });
  const impact = await getKnowledgeGraphArchiveImpact(org.id, detached.knowledgeGraphId);
  await archiveKnowledgeGraph(org.id, detached.knowledgeGraphId, {
    replacementKnowledgeGraphId: graph.id,
    expectedImpactHash: impact.hash,
  });
  expect(
    await prisma.taxonomyContextDelivery.findUniqueOrThrow({ where: { feedbackDirectoryId: detached.id } })
  ).toMatchObject({
    desiredVersion: 2,
    desiredGraphId: graph.id,
    desiredGraphRevision: 1,
    appliedVersion: 0,
  });
  await prisma.organization.delete({ where: { id: org.id } });
  expect(await prisma.taxonomyContextDelivery.count()).toBe(0);
});

test("previous-release dataset creation durably requests its complete default context", async () => {
  const org = await prisma.organization.create({ data: { name: "Context delivery" } });
  const dataset = await prisma.feedbackDirectory.create({
    data: { organizationId: org.id, name: "Feedback" },
  });
  const rows = await prisma.$queryRaw<
    { desiredVersion: number; desiredGraphId: string; desiredGraphRevision: number; appliedVersion: number }[]
  >`
    SELECT "desiredVersion", "desiredGraphId", "desiredGraphRevision", "appliedVersion"
    FROM "TaxonomyContextDelivery" WHERE "feedbackDirectoryId"=${dataset.id}`;
  expect(rows).toEqual([
    {
      desiredVersion: 1,
      desiredGraphId: dataset.knowledgeGraphId,
      desiredGraphRevision: 1,
      appliedVersion: 0,
    },
  ]);
});
