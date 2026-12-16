import { randomUUID } from "node:crypto";
import { beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { createFeedbackDirectory } from "@/modules/ee/feedback-directory/lib/feedback-directory";
import { getKnowledgeGraphGroup, reassignKnowledgeGraphGroup } from "./assignments";
import { createKnowledgeGraph } from "./service";

beforeEach(async () => {
  await resetDb();
});

test("reassignment reviews and moves the entire connected set, retaining detached dataset context", async () => {
  const org = await prisma.organization.create({ data: { name: "Shared context" } });
  const workspaces = await Promise.all(
    ["A", "B", "C"].map((name) => prisma.workspace.create({ data: { organizationId: org.id, name } }))
  );
  const datasets = await Promise.all(
    ["One", "Two", "Detached"].map((name) =>
      prisma.feedbackDirectory.create({ data: { organizationId: org.id, name } })
    )
  );
  for (const [workspace, dataset] of [
    [0, 0],
    [1, 0],
    [1, 1],
    [2, 1],
  ]) {
    await prisma.feedbackDirectoryWorkspace.create({
      data: { workspaceId: workspaces[workspace].id, feedbackDirectoryId: datasets[dataset].id },
    });
  }
  const target = { type: "dataset" as const, id: datasets[0].id };
  const preview = await getKnowledgeGraphGroup(org.id, target);
  expect(preview.workspaceIds).toEqual(workspaces.map((workspace) => workspace.id).sort());
  expect(preview.datasetIds).toEqual(
    datasets
      .slice(0, 2)
      .map((dataset) => dataset.id)
      .sort()
  );
  expect(preview).toMatchObject({
    workspaces: workspaces.map(({ id, name }) => ({ id, name })).sort((a, b) => a.id.localeCompare(b.id)),
    datasets: datasets
      .slice(0, 2)
      .map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  });
  const destination = await createKnowledgeGraph(org.id, {
    name: "Business unit",
    idempotencyKey: randomUUID(),
  });
  const request = { target, knowledgeGraphId: destination.id, expectedGroupHash: preview.hash };
  const moved = await reassignKnowledgeGraphGroup(org.id, request);
  expect(moved).toMatchObject({
    workspaceIds: preview.workspaceIds,
    datasetIds: preview.datasetIds,
    knowledgeGraphId: destination.id,
  });
  expect((await reassignKnowledgeGraphGroup(org.id, request)).hash).toBe(moved.hash);
  expect(
    (await getKnowledgeGraphGroup(org.id, { type: "dataset", id: datasets[2].id })).knowledgeGraphId
  ).toBe(preview.knowledgeGraphId);
  await prisma.feedbackDirectoryWorkspace.deleteMany({ where: { feedbackDirectoryId: datasets[0].id } });
  expect(await getKnowledgeGraphGroup(org.id, target)).toMatchObject({
    workspaceIds: [],
    datasetIds: [datasets[0].id],
    knowledgeGraphId: destination.id,
  });
});

test("the existing dataset creation operation inherits its assigned workspace's current context", async () => {
  const org = await prisma.organization.create({ data: { name: "Existing creation flow" } });
  const workspace = await prisma.workspace.create({
    data: { organizationId: org.id, name: "Business unit" },
  });
  const graph = await createKnowledgeGraph(org.id, {
    name: "Business context",
    idempotencyKey: randomUUID(),
  });
  const target = { type: "workspace" as const, id: workspace.id };
  const preview = await getKnowledgeGraphGroup(org.id, target);
  await reassignKnowledgeGraphGroup(org.id, {
    target,
    knowledgeGraphId: graph.id,
    expectedGroupHash: preview.hash,
  });
  const datasetId = await createFeedbackDirectory(org.id, "New assigned dataset", [workspace.id]);
  expect(await getKnowledgeGraphGroup(org.id, { type: "dataset", id: datasetId })).toMatchObject({
    knowledgeGraphId: graph.id,
    workspaceIds: [workspace.id],
    datasetIds: [datasetId],
  });
});

test("a changed affected set or foreign graph cannot partially reassign shared context", async () => {
  const org = await prisma.organization.create({ data: { name: "Assignment guards" } });
  const workspace = await prisma.workspace.create({ data: { organizationId: org.id, name: "First" } });
  const dataset = await prisma.feedbackDirectory.create({ data: { organizationId: org.id, name: "Shared" } });
  await prisma.feedbackDirectoryWorkspace.create({
    data: { workspaceId: workspace.id, feedbackDirectoryId: dataset.id },
  });
  const target = { type: "dataset" as const, id: dataset.id };
  const previous = await getKnowledgeGraphGroup(org.id, target);
  const destination = await createKnowledgeGraph(org.id, {
    name: "Destination",
    idempotencyKey: randomUUID(),
  });
  const incoming = await prisma.workspace.create({
    data: { organizationId: org.id, name: "Added during review" },
  });
  await prisma.feedbackDirectoryWorkspace.create({
    data: { workspaceId: incoming.id, feedbackDirectoryId: dataset.id },
  });
  await expect(
    reassignKnowledgeGraphGroup(org.id, {
      target,
      knowledgeGraphId: destination.id,
      expectedGroupHash: previous.hash,
    })
  ).rejects.toThrow("group changed");
  const current = await getKnowledgeGraphGroup(org.id, target);
  expect(current.knowledgeGraphId).toBe(previous.knowledgeGraphId);
  expect(current.workspaceIds).toEqual([workspace.id, incoming.id].sort());
  const foreign = await prisma.organization.create({ data: { name: "Foreign" } });
  const foreignGraph = await createKnowledgeGraph(foreign.id, {
    name: "Foreign context",
    idempotencyKey: randomUUID(),
  });
  await expect(
    reassignKnowledgeGraphGroup(org.id, {
      target,
      knowledgeGraphId: foreignGraph.id,
      expectedGroupHash: current.hash,
    })
  ).rejects.toThrow("not found");
  expect((await getKnowledgeGraphGroup(org.id, target)).hash).toBe(current.hash);
  await reassignKnowledgeGraphGroup(org.id, {
    target,
    knowledgeGraphId: destination.id,
    expectedGroupHash: current.hash,
  });
  // An alternate writer cannot bypass the group invariant by patching just one workspace.
  await expect(
    prisma.workspace.update({
      where: { id: workspace.id },
      data: { knowledgeGraphId: previous.knowledgeGraphId },
    })
  ).rejects.toThrow("same Knowledge Graph");
  expect((await getKnowledgeGraphGroup(org.id, target)).knowledgeGraphId).toBe(destination.id);
});
