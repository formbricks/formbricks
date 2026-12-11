import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { getAuthzedClient } from "@/lib/authzed/client";
import { drainAuthzedOutbox } from "@/lib/authzed/outbox-processor";
import { getMcpKnowledgeGraphAccess, setMcpKnowledgeGraphAccess } from "./credential-access";
import { getKnowledgeGraphs } from "./service";

beforeEach(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});

const fixture = async () => {
  const [user, otherUser, organization, foreign] = await Promise.all([
    prisma.user.create({ data: { name: "Graph issuer", email: "graph-issuer@example.com" } }),
    prisma.user.create({ data: { name: "Other issuer", email: "other-issuer@example.com" } }),
    prisma.organization.create({ data: { name: "Named OAuth graph access" } }),
    prisma.organization.create({ data: { name: "Other graph organization" } }),
  ]);
  const client = await prisma.oauthClient.create({
    data: { clientId: "synthetic-graph-client", redirectUris: [] },
  });
  const grant = await prisma.mcpGrant.create({
    data: { userId: user.id, clientId: client.clientId, access: "all", permissions: { surveys: "write" } },
  });
  const [graph] = await getKnowledgeGraphs(organization.id);
  const [foreignGraph] = await getKnowledgeGraphs(foreign.id);
  return { user, otherUser, organization, foreign, grant, graph, foreignGraph };
};

const reaches = async (grantId: string, graphId: string, permission = "mcp_read") =>
  (
    await getAuthzedClient().checkPermission({
      resource: { objectType: "knowledge_graph", objectId: graphId },
      subject: { objectType: "mcp_grant", objectId: grantId },
      permission,
    })
  ).allowed;

test("explicit graph selections are independent of generic all-access reach and organization selections", async () => {
  const f = await fixture();
  await drainAuthzedOutbox();
  expect(await reaches(f.grant.id, f.graph.id)).toBe(false);
  const input = { expectedUpdatedAt: null, grants: [{ graphId: f.graph.id, permission: "manage" }] };
  const saved = await setMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, input);
  expect(await setMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, input)).toEqual(saved);
  expect(await reaches(f.grant.id, f.graph.id, "mcp_manage")).toBe(true);
  expect(await reaches(f.grant.id, f.foreignGraph.id)).toBe(false);
  // A connection may span organizations; changing one named selection keeps the other intact.
  const foreign = await setMcpKnowledgeGraphAccess(f.foreign.id, f.user.id, f.grant.id, {
    expectedUpdatedAt: null,
    canCreate: true,
    grants: [{ graphId: f.foreignGraph.id, permission: "read" }],
  });
  await prisma.mcpGrant.update({ where: { id: f.grant.id }, data: { access: "workspaces" } });
  const narrowed = await setMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, {
    expectedUpdatedAt: saved.updatedAt?.toISOString(),
    grants: [{ graphId: f.graph.id, permission: "read" }],
  });
  expect(narrowed.grants).toEqual([{ graphId: f.graph.id, permission: "read" }]);
  expect(await reaches(f.grant.id, f.graph.id, "mcp_manage")).toBe(false);
  expect(await reaches(f.grant.id, f.graph.id)).toBe(true);
  expect(await reaches(f.grant.id, f.foreignGraph.id)).toBe(true);
  expect(await getMcpKnowledgeGraphAccess(f.foreign.id, f.user.id, f.grant.id)).toEqual(foreign);
  expect(
    await prisma.mcpGrant.findUnique({
      where: { id: f.grant.id },
      select: { access: true, permissions: true },
    })
  ).toEqual({ access: "workspaces", permissions: { surveys: "write" } });
});

test("an issuer cannot read or edit another user's OAuth connection or import foreign graph references", async () => {
  const f = await fixture();
  const saved = await setMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, {
    expectedUpdatedAt: null,
    grants: [{ graphId: f.graph.id, permission: "read" }],
  });
  const request = { expectedUpdatedAt: saved.updatedAt?.toISOString(), canCreate: true };
  await expect(getMcpKnowledgeGraphAccess(f.organization.id, f.otherUser.id, f.grant.id)).rejects.toThrow(
    "MCP connection"
  );
  await expect(
    setMcpKnowledgeGraphAccess(f.organization.id, f.otherUser.id, f.grant.id, request)
  ).rejects.toThrow("MCP connection");
  await expect(
    setMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, {
      ...request,
      grants: [{ graphId: f.foreignGraph.id, permission: "manage" }],
    })
  ).rejects.toThrow("Every selected Knowledge Graph");
  await expect(
    setMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, {
      ...request,
      grants: [{ graphId: f.graph.id, permission: "manage", userId: f.otherUser.id }],
    })
  ).rejects.toThrow("Invalid Knowledge Graph credential grants");
  expect(await getMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id)).toEqual(saved);
});

test("concurrent named grant edits have one winner and deletion cleans the new reach through its own outbox target", async () => {
  const f = await fixture();
  const saved = await setMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, {
    expectedUpdatedAt: null,
    grants: [{ graphId: f.graph.id, permission: "read" }],
  });
  const outcomes = await Promise.allSettled([
    setMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, {
      expectedUpdatedAt: saved.updatedAt?.toISOString(),
      canCreate: true,
    }),
    setMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, {
      expectedUpdatedAt: saved.updatedAt?.toISOString(),
      grants: [],
    }),
  ]);
  expect(outcomes.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
  expect(outcomes.filter(({ status }) => status === "rejected")).toHaveLength(1);
  const current = await getMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id);
  await setMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, {
    expectedUpdatedAt: current.updatedAt?.toISOString(),
    grants: [{ graphId: f.graph.id, permission: "manage" }],
  });
  expect(await reaches(f.grant.id, f.graph.id, "mcp_manage")).toBe(true);
  await prisma.mcpGrant.delete({ where: { id: f.grant.id } });
  expect(await prisma.mcpKnowledgeGraphAccess.count({ where: { grantId: f.grant.id } })).toBe(0);
  expect(
    await prisma.authzedProjectionOutbox.count({
      where: { targetType: "knowledge_graph_mcp", primaryId: f.grant.id },
    })
  ).toBeGreaterThan(0);
  expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0 });
  expect(await reaches(f.grant.id, f.graph.id)).toBe(false);
});

test("historical named grants remain readable and capability-only updates preserve all pages", async () => {
  const f = await fixture();
  const ids = Array.from({ length: 251 }, (_, index) => `g${index.toString().padStart(23, "0")}`);
  await prisma.knowledgeGraph.createMany({
    data: ids.map((id, index) => ({ id, name: `Stored ${index}`, organizationId: f.organization.id })),
  });
  await prisma.mcpKnowledgeGraphAccess.create({
    data: {
      grantId: f.grant.id,
      organizationId: f.organization.id,
      grants: { createMany: { data: ids.map((graphId) => ({ graphId, permission: "read" })) } },
    },
  });
  const first = await getMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id);
  expect(first.grants).toHaveLength(250);
  const last = await getMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, first.nextCursor);
  expect([...first.grants, ...last.grants].map(({ graphId }) => graphId)).toEqual(ids);
  expect(last.nextCursor).toBeNull();
  await expect(
    getMcpKnowledgeGraphAccess(f.foreign.id, f.user.id, f.grant.id, first.nextCursor)
  ).rejects.toThrow("cursor");
  const updated = await setMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, {
    expectedUpdatedAt: first.updatedAt?.toISOString(),
    canCreate: true,
  });
  expect(
    await getMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, updated.nextCursor)
  ).toMatchObject({ grants: last.grants });
  await expect(
    getMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, first.nextCursor)
  ).rejects.toThrow("changed");
});

test("a rolled-back OAuth grant save leaves narrowed reach and a durable restoration event", async () => {
  const f = await fixture();
  const saved = await setMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, {
    expectedUpdatedAt: null,
    canCreate: true,
    grants: [{ graphId: f.graph.id, permission: "manage" }],
  });
  await drainAuthzedOutbox();
  const creates = async () =>
    (
      await getAuthzedClient().checkPermission({
        resource: { objectType: "knowledge_graph_organization", objectId: f.organization.id },
        subject: { objectType: "mcp_grant", objectId: f.grant.id },
        permission: "mcp_create",
      })
    ).allowed;
  expect(await creates()).toBe(true);
  const transaction = prisma.$transaction.bind(prisma);
  const fault = vi.spyOn(prisma, "$transaction").mockImplementationOnce(async (callback, options) =>
    transaction(async (tx) => {
      await callback(tx);
      expect(await reaches(f.grant.id, f.graph.id, "mcp_manage")).toBe(false);
      expect(await creates()).toBe(false);
      expect(await reaches(f.grant.id, f.graph.id)).toBe(true);
      throw new Error("Injected OAuth commit failure");
    }, options)
  );
  try {
    await expect(
      setMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id, {
        expectedUpdatedAt: saved.updatedAt?.toISOString(),
        canCreate: false,
        grants: [{ graphId: f.graph.id, permission: "read" }],
      })
    ).rejects.toThrow("Injected OAuth commit failure");
  } finally {
    fault.mockRestore();
  }
  expect(await getMcpKnowledgeGraphAccess(f.organization.id, f.user.id, f.grant.id)).toEqual(saved);
  expect(await reaches(f.grant.id, f.graph.id, "mcp_manage")).toBe(false);
  expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0 });
  expect(await reaches(f.grant.id, f.graph.id, "mcp_manage")).toBe(true);
  expect(await creates()).toBe(true);
});

// Every retained fixture stays below the operator prune cap, including the 251-grant historical case.
afterAll(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});
