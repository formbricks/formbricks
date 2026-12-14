import { randomUUID } from "node:crypto";
import { beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { archiveKnowledgeGraph, getKnowledgeGraphArchiveImpact } from "./archive";
import { getKnowledgeGraphGroup } from "./assignments";
import { createKnowledgeGraph, getKnowledgeGraphs } from "./service";

beforeEach(async () => {
  await resetDb();
});

test("archiving replaces every reference, including detached datasets, and transfers the default atomically", async () => {
  const org = await prisma.organization.create({ data: { name: "Archive context" } });
  const workspace = await prisma.workspace.create({ data: { organizationId: org.id, name: "Team" } });
  const detached = await prisma.feedbackDirectory.create({
    data: { organizationId: org.id, name: "Retained data" },
  });
  const original = (await getKnowledgeGraphs(org.id))[0];
  const destination = await createKnowledgeGraph(org.id, {
    name: "Replacement",
    idempotencyKey: randomUUID(),
  });
  const impact = await getKnowledgeGraphArchiveImpact(org.id, original.id);
  expect(impact).toMatchObject({
    workspaceIds: [workspace.id],
    datasetIds: [detached.id],
    workspaces: [{ id: workspace.id, name: "Team" }],
    datasets: [{ id: detached.id, name: "Retained data" }],
  });
  await expect(
    archiveKnowledgeGraph(org.id, original.id, { expectedImpactHash: impact.hash })
  ).rejects.toThrow("replacement");
  expect(await getKnowledgeGraphs(org.id)).toHaveLength(2);
  const request = { expectedImpactHash: impact.hash, replacementKnowledgeGraphId: destination.id };
  const archived = await archiveKnowledgeGraph(org.id, original.id, request);
  expect((await archiveKnowledgeGraph(org.id, original.id, request)).archivedAt).toEqual(archived.archivedAt);
  expect(await getKnowledgeGraphs(org.id)).toMatchObject([{ id: destination.id, isDefault: true }]);
  expect(
    (await getKnowledgeGraphGroup(org.id, { type: "workspace", id: workspace.id })).knowledgeGraphId
  ).toBe(destination.id);
  expect((await getKnowledgeGraphGroup(org.id, { type: "dataset", id: detached.id })).knowledgeGraphId).toBe(
    destination.id
  );
  const later = await prisma.workspace.create({
    data: { organizationId: org.id, name: "Created after archive" },
  });
  expect(later.knowledgeGraphId).toBe(destination.id);
  await prisma.organization.delete({ where: { id: org.id } });
  expect(await getKnowledgeGraphs(org.id)).toEqual([]);
});
