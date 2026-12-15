import { randomUUID } from "node:crypto";
import { beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { InvalidInputError } from "@formbricks/types/errors";
import { resetDb } from "@/integration/reset-db";
import {
  createKnowledgeGraph,
  getKnowledgeGraph,
  getKnowledgeGraphRevision,
  getKnowledgeGraphs,
  updateKnowledgeGraph,
} from "./service";

beforeEach(async () => {
  await resetDb();
});

test("new organizations and previous-release writers receive one stable empty Knowledge Graph", async () => {
  const organization = await prisma.organization.create({ data: { name: "Knowledge Graph contract" } });
  const graphs = await getKnowledgeGraphs(organization.id);
  expect(graphs).toHaveLength(1);
  expect(graphs[0]).toMatchObject({
    isDefault: true,
    revision: 1,
    document: { schemaVersion: 1, sections: [] },
  });
  const workspace = await prisma.workspace.create({
    data: { organizationId: organization.id, name: "Team" },
  });
  const dataset = await prisma.feedbackDirectory.create({
    data: { organizationId: organization.id, name: "Feedback" },
  });
  expect(workspace.knowledgeGraphId).toBe(graphs[0].id);
  expect(dataset.knowledgeGraphId).toBe(graphs[0].id);
  await prisma.feedbackDirectoryWorkspace.create({
    data: { workspaceId: workspace.id, feedbackDirectoryId: dataset.id },
  });
  await prisma.feedbackDirectoryWorkspace.delete({
    where: {
      feedbackDirectoryId_workspaceId: { workspaceId: workspace.id, feedbackDirectoryId: dataset.id },
    },
  });
  const retained = await prisma.feedbackDirectory.findUniqueOrThrow({ where: { id: dataset.id } });
  expect(retained.knowledgeGraphId).toBe(graphs[0].id);
  expect(await getKnowledgeGraphs(organization.id)).toHaveLength(1);
});

test("concurrent content updates have one winner and concurrent create retries identify one graph", async () => {
  const org = await prisma.organization.create({ data: { name: "Concurrent context" } });
  const request = { name: "Business", idempotencyKey: randomUUID() };
  const [first, retry] = await Promise.all([
    createKnowledgeGraph(org.id, request),
    createKnowledgeGraph(org.id, request),
  ]);
  expect(first.id).toBe(retry.id);
  expect(await getKnowledgeGraphs(org.id)).toHaveLength(2);
  const outcomes = await Promise.allSettled(
    ["First edit", "Second edit"].map((name) =>
      updateKnowledgeGraph(org.id, first.id, {
        expectedUpdatedAt: first.updatedAt.toISOString(),
        name,
      })
    )
  );
  expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
  expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
  const winner = outcomes.find((outcome) => outcome.status === "fulfilled");
  if (winner?.status !== "fulfilled") throw new Error("Missing update winner");
  expect(await getKnowledgeGraph(org.id, first.id)).toMatchObject({ name: winner.value.name, revision: 2 });
});

test("stored content stays readable above current write caps, and new cap errors name their limit", async () => {
  const org = await prisma.organization.create({ data: { name: "Historical context" } });
  const historical = {
    schemaVersion: 1,
    sections: Array.from({ length: 101 }, (_, index) => ({
      id: `historical-${index}`,
      name: "Existing section",
      description: "",
      items: [],
    })),
  };
  const legacy = await prisma.knowledgeGraph.create({
    data: { organizationId: org.id, name: "Older limit", document: historical },
  });
  expect((await getKnowledgeGraph(org.id, legacy.id))?.document.sections).toHaveLength(101);
  const renamed = await updateKnowledgeGraph(org.id, legacy.id, {
    name: "Name only",
    expectedUpdatedAt: legacy.updatedAt.toISOString(),
  });
  expect(renamed.document.sections).toHaveLength(101);
  expect((await getKnowledgeGraphRevision(org.id, legacy.id, 1))?.document.sections).toHaveLength(101);
  const oversized = {
    schemaVersion: 1,
    sections: [
      {
        id: "large",
        name: "Section",
        description: "",
        items: Array.from({ length: 100 }, (_, index) => ({
          id: `large-${index}`,
          name: "Item",
          description: "界".repeat(8000),
        })),
      },
    ],
  };
  await expect(
    createKnowledgeGraph(org.id, { name: "Too large", idempotencyKey: randomUUID(), document: oversized })
  ).rejects.toThrow("262144 bytes");
  expect(await getKnowledgeGraphs(org.id)).toHaveLength(2);
});

test("content writes preserve identity and immutable versions, reject stale or invalid imports, and retry once", async () => {
  const org = await prisma.organization.create({ data: { name: "Context versions" } });
  const document = {
    schemaVersion: 1,
    sections: [
      {
        id: "products",
        name: "Products",
        description: "",
        items: [{ id: "checkout", name: "Checkout", description: "The purchase flow" }],
      },
    ],
  };
  const input = { name: "Business", document, idempotencyKey: randomUUID() };
  const created = await createKnowledgeGraph(org.id, input);
  expect(created).toMatchObject({ name: "Business", revision: 1, document });
  expect((await createKnowledgeGraph(org.id, input)).id).toBe(created.id);
  expect(created).not.toHaveProperty("creationHash");
  expect(created).not.toHaveProperty("creationKey");
  const replacement = {
    schemaVersion: 1,
    sections: [{ id: "support", name: "Support", description: "Help with products", items: [] }],
  };
  const change = {
    expectedUpdatedAt: created.updatedAt.toISOString(),
    name: "Customer context",
    document: replacement,
  };
  const updated = await updateKnowledgeGraph(org.id, created.id, change);
  expect(updated).toMatchObject({
    id: created.id,
    name: "Customer context",
    revision: 2,
    document: replacement,
  });
  expect((await updateKnowledgeGraph(org.id, created.id, change)).revision).toBe(2);
  expect(await getKnowledgeGraphRevision(org.id, created.id, 1)).toMatchObject({ revision: 1, document });
  expect(await getKnowledgeGraphRevision(org.id, created.id, 2)).toMatchObject({
    revision: 2,
    document: replacement,
  });
  await expect(updateKnowledgeGraph(org.id, created.id, { ...change, name: "Lost update" })).rejects.toThrow(
    "changed"
  );
  await expect(
    updateKnowledgeGraph(org.id, created.id, {
      expectedUpdatedAt: updated.updatedAt.toISOString(),
      document: { ...replacement, organizationId: "foreign" },
    })
  ).rejects.toThrow(InvalidInputError);
  expect(await getKnowledgeGraph(org.id, created.id)).toMatchObject(updated);
  await expect(createKnowledgeGraph(org.id, { ...input, name: "Different request" })).rejects.toThrow(
    "Idempotency"
  );
  const other = await prisma.organization.create({ data: { name: "Other organization" } });
  expect(await getKnowledgeGraph(other.id, created.id)).toBeNull();
  await expect(updateKnowledgeGraph(other.id, created.id, change)).rejects.toThrow("not found");
});

test("archived Knowledge Graphs free active capacity while active graphs retain their limit", async () => {
  const org = await prisma.organization.create({ data: { name: "Graph capacity" } });
  await prisma.knowledgeGraph.createMany({
    data: Array.from({ length: 100 }, (_, index) => ({
      organizationId: org.id,
      name: `Archived ${index}`,
      archivedAt: new Date(),
    })),
  });
  await expect(
    createKnowledgeGraph(org.id, { name: "Replacement", idempotencyKey: randomUUID() })
  ).resolves.toMatchObject({ name: "Replacement" });
  await prisma.knowledgeGraph.createMany({
    data: Array.from({ length: 98 }, (_, index) => ({
      organizationId: org.id,
      name: `Active ${index}`,
    })),
  });
  await expect(
    createKnowledgeGraph(org.id, { name: "Beyond active limit", idempotencyKey: randomUUID() })
  ).rejects.toThrow("at most 100 Knowledge Graphs");
});

test("retained graph storage accepts its last slot and rejects the next create independently of active capacity", async () => {
  const org = await prisma.organization.create({ data: { name: "Retained graph storage" } });
  await prisma.knowledgeGraph.createMany({
    data: Array.from({ length: 9998 }, (_, index) => ({
      organizationId: org.id,
      name: `Retained ${index}`,
      archivedAt: new Date(),
    })),
  });
  await expect(
    createKnowledgeGraph(org.id, { name: "Last retained slot", idempotencyKey: randomUUID() })
  ).resolves.toMatchObject({ name: "Last retained slot" });
  await expect(
    createKnowledgeGraph(org.id, { name: "Beyond retained limit", idempotencyKey: randomUUID() })
  ).rejects.toThrow("retained history storage limit");
});
