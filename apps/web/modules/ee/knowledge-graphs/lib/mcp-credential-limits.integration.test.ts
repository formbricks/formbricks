import { afterAll, beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { readKnowledgeGraphMcpSource } from "@/lib/authzed/knowledge-graph-mcp-source";
import {
  getMcpKnowledgeGraphAccess,
  setApiKeyKnowledgeGraphAccess,
  setMcpKnowledgeGraphAccess,
} from "./credential-access";
import { getKnowledgeGraphs } from "./service";

beforeEach(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});

const fixture = async () => {
  const organization = await prisma.organization.create({ data: { name: "OAuth graph limits" } });
  const user = await prisma.user.create({ data: { name: "Issuer", email: "limits-issuer@example.com" } });
  const client = await prisma.oauthClient.create({ data: { clientId: "limits-client", redirectUris: [] } });
  const grant = await prisma.mcpGrant.create({ data: { userId: user.id, clientId: client.clientId } });
  return { organization, user, grant };
};

test("OAuth selection accepts 100 distinct graphs, rejects 101 and rejects duplicates atomically", async () => {
  const f = await fixture();
  const ids = Array.from({ length: 101 }, (_, i) => `g${String(i).padStart(23, "0")}`);
  await prisma.knowledgeGraph.createMany({
    data: ids.map((id) => ({ id, name: id, organizationId: f.organization.id })),
  });
  const selected = ids.slice(0, 100).map((graphId) => ({ graphId, permission: "read" }));
  const saved = await setMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, {
    expectedUpdatedAt: null,
    grants: selected,
  });
  expect(saved.grants).toHaveLength(100);
  await expect(
    setMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, {
      expectedUpdatedAt: saved.updatedAt?.toISOString(),
      grants: ids.map((graphId) => ({ graphId, permission: "read" })),
    })
  ).rejects.toThrow("100");
  await expect(
    setMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, {
      expectedUpdatedAt: saved.updatedAt?.toISOString(),
      grants: [selected[0], selected[0]],
    })
  ).rejects.toThrow("Invalid Knowledge Graph credential grants");
  expect(await getMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id)).toEqual(saved);
});

test("a graph's actual 10000-credential budget is shared by API keys and OAuth connections", async () => {
  const f = await fixture();
  const [graph] = await getKnowledgeGraphs(f.organization.id);
  // Two families at 5000 each reach the exact shared limit; neither may add a 10001st credential.
  for (let offset = 0; offset < 5_000; offset += 1_000) {
    const ids = Array.from({ length: 1_000 }, (_, i) => String(offset + i).padStart(23, "0"));
    await prisma.apiKey.createMany({
      data: ids.map((id) => ({
        id: `k${id}`,
        organizationId: f.organization.id,
        label: "Reader",
        hashedKey: "synthetic",
      })),
    });
    await prisma.apiKeyKnowledgeGraphAccess.createMany({
      data: ids.map((id) => ({ apiKeyId: `k${id}`, organizationId: f.organization.id })),
    });
    await prisma.apiKeyKnowledgeGraphGrant.createMany({
      data: ids.map((id) => ({
        apiKeyId: `k${id}`,
        organizationId: f.organization.id,
        graphId: graph.id,
        permission: "read",
      })),
    });
    await prisma.oauthClient.createMany({
      data: ids.map((id) => ({ clientId: `client${id}`, redirectUris: [] })),
    });
    await prisma.mcpGrant.createMany({
      data: ids.map((id) => ({ id: `m${id}`, userId: f.user.id, clientId: `client${id}` })),
    });
    await prisma.mcpKnowledgeGraphAccess.createMany({
      data: ids.map((id) => ({ grantId: `m${id}`, organizationId: f.organization.id })),
    });
    await prisma.mcpKnowledgeGraphGrant.createMany({
      data: ids.map((id) => ({
        grantId: `m${id}`,
        organizationId: f.organization.id,
        graphId: graph.id,
        permission: "read",
      })),
    });
  }
  const key = await prisma.apiKey.create({
    data: { organizationId: f.organization.id, label: "Extra", hashedKey: "synthetic" },
  });
  const request = { expectedUpdatedAt: null, grants: [{ graphId: graph.id, permission: "manage" }] };
  await expect(setMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, request)).rejects.toThrow(
    "at most 10000 credential grants"
  );
  await expect(setApiKeyKnowledgeGraphAccess(f.organization.id, key.id, request)).rejects.toThrow(
    "at most 10000 credential grants"
  );
  expect(await prisma.mcpKnowledgeGraphAccess.count({ where: { grantId: f.grant.id } })).toBe(0);
  expect(await prisma.apiKeyKnowledgeGraphAccess.count({ where: { apiKeyId: key.id } })).toBe(0);
  const existingId = `m${String(0).padStart(23, "0")}`;
  const existing = await getMcpKnowledgeGraphAccess(f.organization.id, f.user.id, existingId);
  expect(
    await setMcpKnowledgeGraphAccess(f.organization.id, f.user.id, existingId, {
      expectedUpdatedAt: existing.updatedAt?.toISOString(),
      grants: [{ graphId: graph.id, permission: "manage" }],
    })
  ).toMatchObject({ grants: [{ graphId: graph.id, permission: "manage" }] });
});

test("the flat OAuth source rejects 10001 historical named selections before any projection", async () => {
  const f = await fixture();
  await prisma.mcpKnowledgeGraphAccess.create({
    data: { grantId: f.grant.id, organizationId: f.organization.id },
  });
  const ids = Array.from({ length: 10_001 }, (_, i) => `g${String(i).padStart(23, "0")}`);
  await prisma.knowledgeGraph.createMany({
    data: ids.map((id) => ({ id, name: id, organizationId: f.organization.id })),
  });
  await prisma.mcpKnowledgeGraphGrant.createMany({
    data: ids.map((graphId) => ({
      grantId: f.grant.id,
      organizationId: f.organization.id,
      graphId,
      permission: "read",
    })),
  });
  await expect(readKnowledgeGraphMcpSource(f.grant.id)).rejects.toMatchObject({
    code: "authzed_projection_invalid_source",
  });
  await prisma.mcpKnowledgeGraphGrant.delete({
    where: { grantId_graphId: { grantId: f.grant.id, graphId: ids[ids.length - 1] } },
  });
  expect(await readKnowledgeGraphMcpSource(f.grant.id)).toHaveLength(10_001);
});

test("the flat OAuth source independently bounds organization capabilities at 10000", async () => {
  const f = await fixture();
  const ids = Array.from({ length: 10_001 }, (_, i) => `o${String(i).padStart(23, "0")}`);
  await prisma.organization.createMany({ data: ids.map((id) => ({ id, name: id })) });
  await prisma.mcpKnowledgeGraphAccess.createMany({
    data: ids.map((organizationId) => ({ grantId: f.grant.id, organizationId, canCreate: true })),
  });
  await expect(readKnowledgeGraphMcpSource(f.grant.id)).rejects.toMatchObject({
    code: "authzed_projection_invalid_source",
  });
  await prisma.mcpKnowledgeGraphAccess.delete({
    where: { grantId_organizationId: { grantId: f.grant.id, organizationId: ids[ids.length - 1] } },
  });
  expect(await readKnowledgeGraphMcpSource(f.grant.id)).toHaveLength(20_000);
});

// Every retained fixture stays below the operator prune cap, including the 251-grant historical case.
afterAll(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});
