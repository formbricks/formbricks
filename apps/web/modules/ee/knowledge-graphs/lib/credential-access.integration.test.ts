import { beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { getApiKeysWithEnvironmentPermissions } from "@/modules/organization/settings/api-keys/lib/api-key";
import { getApiKeyKnowledgeGraphAccess, setApiKeyKnowledgeGraphAccess } from "./credential-access";
import { getKnowledgeGraphs, updateKnowledgeGraph } from "./service";

beforeEach(async () => {
  await resetDb();
});

test("named graph grants survive content replacement and grant retries do not advance the version", async () => {
  const organization = await prisma.organization.create({ data: { name: "Explicit graph access" } });
  const [graph] = await getKnowledgeGraphs(organization.id);
  const apiKey = await prisma.apiKey.create({
    data: { organizationId: organization.id, label: "Named graph reader", hashedKey: "synthetic-hash" },
  });
  const request = {
    expectedUpdatedAt: null,
    canCreate: false,
    grants: [{ graphId: graph.id, permission: "read" }],
  };
  const first = await setApiKeyKnowledgeGraphAccess(organization.id, apiKey.id, request);
  const retry = await setApiKeyKnowledgeGraphAccess(organization.id, apiKey.id, request);
  expect(retry).toEqual(first);
  expect(first.grants).toEqual([{ graphId: graph.id, permission: "read" }]);
  await updateKnowledgeGraph(organization.id, graph.id, {
    expectedUpdatedAt: graph.updatedAt.toISOString(),
    document: {
      schemaVersion: 1,
      sections: [{ id: "products", name: "Products", description: "Context is data", items: [] }],
    },
  });
  expect(await getApiKeyKnowledgeGraphAccess(organization.id, apiKey.id)).toEqual(first);
});

test("concurrent grant edits have one winner and revocation removes only named graph authority", async () => {
  const organization = await prisma.organization.create({ data: { name: "Concurrent graph grants" } });
  const workspace = await prisma.workspace.create({
    data: { organizationId: organization.id, name: "Unrelated access" },
  });
  const [graph] = await getKnowledgeGraphs(organization.id);
  const apiKey = await prisma.apiKey.create({
    data: {
      organizationId: organization.id,
      label: "Explicit authority",
      hashedKey: "synthetic-hash",
      organizationAccess: { accessControl: { write: true } },
      apiKeyWorkspaces: { create: { workspaceId: workspace.id, permission: "manage" } },
    },
  });
  const first = await setApiKeyKnowledgeGraphAccess(organization.id, apiKey.id, {
    expectedUpdatedAt: null,
    canCreate: false,
    grants: [{ graphId: graph.id, permission: "read" }],
  });
  if (!first.updatedAt) throw new Error("The initial grant must have a version");
  const outcomes = await Promise.allSettled([
    setApiKeyKnowledgeGraphAccess(organization.id, apiKey.id, {
      expectedUpdatedAt: first.updatedAt.toISOString(),
      canCreate: true,
      grants: [{ graphId: graph.id, permission: "read" }],
    }),
    setApiKeyKnowledgeGraphAccess(organization.id, apiKey.id, {
      expectedUpdatedAt: first.updatedAt.toISOString(),
      canCreate: false,
      grants: [{ graphId: graph.id, permission: "manage" }],
    }),
  ]);
  expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(outcomes.filter((result) => result.status === "rejected")).toHaveLength(1);
  const stored = await getApiKeyKnowledgeGraphAccess(organization.id, apiKey.id);
  if (!stored.updatedAt) throw new Error("The winning grant must have a version");
  const cleared = await setApiKeyKnowledgeGraphAccess(organization.id, apiKey.id, {
    expectedUpdatedAt: stored.updatedAt.toISOString(),
    canCreate: false,
    grants: [],
  });
  expect(cleared).toMatchObject({ canCreate: false, grants: [] });
  expect(await getApiKeyKnowledgeGraphAccess(organization.id, apiKey.id)).toEqual(cleared);
  expect(await getKnowledgeGraphs(organization.id)).toHaveLength(1);
  expect(
    (await getApiKeysWithEnvironmentPermissions(organization.id)).find((key) => key.id === apiKey.id)
  ).toMatchObject({
    organizationAccess: { accessControl: { write: true } },
    apiKeyWorkspaces: [{ workspaceId: workspace.id, permission: "manage" }],
  });
});

test("foreign keys, foreign graphs and invalid payloads cannot partially replace a grant set", async () => {
  const [organization, foreign] = await Promise.all([
    prisma.organization.create({ data: { name: "Grant owner" } }),
    prisma.organization.create({ data: { name: "Foreign context" } }),
  ]);
  const [graph] = await getKnowledgeGraphs(organization.id);
  const [foreignGraph] = await getKnowledgeGraphs(foreign.id);
  const apiKey = await prisma.apiKey.create({
    data: { organizationId: organization.id, label: "Named graph", hashedKey: "synthetic-hash" },
  });
  const original = await setApiKeyKnowledgeGraphAccess(organization.id, apiKey.id, {
    expectedUpdatedAt: null,
    canCreate: false,
    grants: [{ graphId: graph.id, permission: "read" }],
  });
  if (!original.updatedAt) throw new Error("Missing grant version");
  const base = { expectedUpdatedAt: original.updatedAt.toISOString(), canCreate: false };
  await expect(setApiKeyKnowledgeGraphAccess(foreign.id, apiKey.id, { ...base, grants: [] })).rejects.toThrow(
    "API key"
  );
  await expect(
    setApiKeyKnowledgeGraphAccess(organization.id, apiKey.id, {
      ...base,
      grants: [{ graphId: foreignGraph.id, permission: "manage" }],
    })
  ).rejects.toThrow("Every selected Knowledge Graph");
  await expect(
    setApiKeyKnowledgeGraphAccess(organization.id, apiKey.id, {
      ...base,
      grants: [{ graphId: graph.id, permission: "manage", organizationId: foreign.id }],
    })
  ).rejects.toThrow("Invalid Knowledge Graph credential grants");
  await expect(
    setApiKeyKnowledgeGraphAccess(organization.id, apiKey.id, {
      ...base,
      grants: [
        { graphId: graph.id, permission: "read" },
        { graphId: graph.id, permission: "manage" },
      ],
    })
  ).rejects.toThrow("Invalid Knowledge Graph credential grants");
  expect(await getApiKeyKnowledgeGraphAccess(organization.id, apiKey.id)).toEqual(original);
});

test("stored grant sets remain readable above current write limits and a capability-only patch preserves them", async () => {
  const organization = await prisma.organization.create({ data: { name: "Historical credential grants" } });
  const apiKey = await prisma.apiKey.create({
    data: { organizationId: organization.id, label: "Historical reader", hashedKey: "synthetic-hash" },
  });
  const graphIds = Array.from({ length: 251 }, (_, index) => `g${index.toString().padStart(23, "0")}`);
  await prisma.knowledgeGraph.createMany({
    data: graphIds.map((id, index) => ({
      id,
      organizationId: organization.id,
      name: `Historical graph ${index}`,
    })),
  });
  await prisma.apiKeyKnowledgeGraphAccess.create({
    data: {
      apiKeyId: apiKey.id,
      organizationId: organization.id,
      grants: { createMany: { data: graphIds.map((graphId) => ({ graphId, permission: "read" })) } },
    },
  });
  const original = await getApiKeyKnowledgeGraphAccess(organization.id, apiKey.id);
  expect(original.grants).toHaveLength(250);
  expect(original.nextCursor).toEqual(expect.any(String));
  const finalPage = await getApiKeyKnowledgeGraphAccess(organization.id, apiKey.id, original.nextCursor);
  expect(finalPage.nextCursor).toBeNull();
  await expect(
    getApiKeyKnowledgeGraphAccess("foreignorg123", apiKey.id, original.nextCursor)
  ).rejects.toThrow("cursor");
  await expect(getApiKeyKnowledgeGraphAccess(organization.id, apiKey.id, "A".repeat(513))).rejects.toThrow(
    "512"
  );
  expect([...original.grants, ...finalPage.grants].map(({ graphId }) => graphId)).toEqual(graphIds);
  if (!original.updatedAt) throw new Error("Missing historical grant version");
  const updated = await setApiKeyKnowledgeGraphAccess(organization.id, apiKey.id, {
    expectedUpdatedAt: original.updatedAt.toISOString(),
    canCreate: true,
  });
  expect(updated.canCreate).toBe(true);
  expect(updated.grants).toEqual(original.grants);
  const preserved = await getApiKeyKnowledgeGraphAccess(organization.id, apiKey.id, updated.nextCursor);
  expect(preserved.grants).toEqual(finalPage.grants);
  await expect(
    getApiKeyKnowledgeGraphAccess(organization.id, apiKey.id, original.nextCursor)
  ).rejects.toThrow("changed");
});

test("credential selection and graph grant limits reject the whole change", async () => {
  const organization = await prisma.organization.create({ data: { name: "Bounded graph access" } });
  const [graph] = await getKnowledgeGraphs(organization.id);
  const keyIds = Array.from({ length: 10_000 }, (_, index) => `k${index.toString().padStart(23, "0")}`);
  for (let offset = 0; offset < keyIds.length; offset += 1_000) {
    const page = keyIds.slice(offset, offset + 1_000);
    await prisma.apiKey.createMany({
      data: page.map((id) => ({ id, organizationId: organization.id, label: "Reader", hashedKey: "test" })),
    });
    await prisma.apiKeyKnowledgeGraphAccess.createMany({
      data: page.map((apiKeyId) => ({ apiKeyId, organizationId: organization.id })),
    });
    await prisma.apiKeyKnowledgeGraphGrant.createMany({
      data: page.map((apiKeyId) => ({
        apiKeyId,
        organizationId: organization.id,
        graphId: graph.id,
        permission: "read",
      })),
    });
  }
  const key = await prisma.apiKey.create({
    data: { organizationId: organization.id, label: "One beyond the limit", hashedKey: "test" },
  });
  await expect(
    setApiKeyKnowledgeGraphAccess(organization.id, key.id, {
      expectedUpdatedAt: null,
      canCreate: true,
      grants: [{ graphId: graph.id, permission: "manage" }],
    })
  ).rejects.toThrow("at most 10000 credential grants");
  await expect(
    setApiKeyKnowledgeGraphAccess(organization.id, key.id, {
      expectedUpdatedAt: null,
      grants: Array.from({ length: 101 }, (_, index) => ({
        graphId: `g${index.toString().padStart(23, "0")}`,
        permission: "read",
      })),
    })
  ).rejects.toThrow("100");
  expect(await getApiKeyKnowledgeGraphAccess(organization.id, key.id)).toEqual({
    canCreate: false,
    updatedAt: null,
    grants: [],
    nextCursor: null,
  });
});
