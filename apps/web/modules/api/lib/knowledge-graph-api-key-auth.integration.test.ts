import { NextRequest } from "next/server";
import { afterAll, beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { TOrganizationAccessFlags } from "@formbricks/types/api-key";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { can } from "@/lib/authorization";
import { authenticateMcpRequest } from "@/modules/mcp/auth";
import { createApiKey } from "@/modules/organization/settings/api-keys/lib/api-key";
import { authenticateApiKeyFromHeaders } from "./api-key-auth";

beforeEach(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});
afterAll(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});

const fixture = async ({
  workspacePermission,
  accessControl = false,
  knowledgeGraphs,
}: {
  workspacePermission?: "read" | "manage";
  accessControl?: boolean;
  knowledgeGraphs?: TOrganizationAccessFlags;
} = {}) => {
  const organization = await prisma.organization.create({ data: { name: "Scoped graph key" } });
  const issuer = await prisma.user.create({
    data: { name: "Issuer", email: `key-issuer-${organization.id}@example.com` },
  });
  const workspace = await prisma.workspace.create({
    data: { name: "Key workspace", organizationId: organization.id },
  });
  const graph = await prisma.knowledgeGraph.create({
    data: { organizationId: organization.id, name: "Organization context" },
  });
  const key = await createApiKey(organization.id, issuer.id, {
    label: "Knowledge Graphs key",
    organizationAccess: {
      accessControl: { read: accessControl, write: accessControl },
      ...(knowledgeGraphs ? { knowledgeGraphs } : {}),
    },
    workspacePermissions: workspacePermission
      ? [{ workspaceId: workspace.id, permission: workspacePermission }]
      : [],
  });
  await synchronizeAuthzedIntegrationFixture();
  return { organization, graph, key, workspace, headers: new Headers({ "x-api-key": key.actualKey }) };
};
type TFixture = Awaited<ReturnType<typeof fixture>>;
const mcp = (f: TFixture) =>
  authenticateMcpRequest(
    new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: f.headers,
    })
  );
const keyCan = (f: TFixture, action: "knowledgeGraph.read" | "knowledgeGraph.manage", graphId: string) =>
  can({ type: "apiKey", id: f.key.id }, action, { type: "knowledgeGraph", id: graphId });

test("a graph-only key authenticates only on opted-in surfaces and reads every graph in its organization", async () => {
  const f = await fixture({ knowledgeGraphs: { read: true, write: false } });
  const second = await prisma.knowledgeGraph.create({
    data: { organizationId: f.organization.id, name: "Second context" },
  });
  await synchronizeAuthzedIntegrationFixture();
  expect(await authenticateApiKeyFromHeaders(f.headers)).toBeNull();
  expect(
    await authenticateApiKeyFromHeaders(f.headers, { allowKnowledgeGraphOnlyApiKey: true })
  ).toMatchObject({
    apiKeyId: f.key.id,
    organizationId: f.organization.id,
    workspacePermissions: [],
  });
  const result = await mcp(f);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("The graph-only key was refused");
  expect(result.authInfo.scopes).toEqual(["knowledgeGraphs:read"]);
  expect(await keyCan(f, "knowledgeGraph.read", f.graph.id)).toBe(true);
  expect(await keyCan(f, "knowledgeGraph.read", second.id)).toBe(true);
  expect(await keyCan(f, "knowledgeGraph.manage", f.graph.id)).toBe(false);
  expect(
    await can({ type: "apiKey", id: f.key.id }, "knowledgeGraphOrganization.create", {
      type: "knowledgeGraphOrganization",
      id: f.organization.id,
    })
  ).toBe(false);
  expect(
    await can({ type: "apiKey", id: f.key.id }, "workspace.read", { type: "workspace", id: f.workspace.id })
  ).toBe(false);
});

test("a Knowledge Graphs key reaches nothing in another organization", async () => {
  const f = await fixture({ knowledgeGraphs: { read: true, write: true } });
  const foreign = await fixture();
  expect(await keyCan(f, "knowledgeGraph.read", foreign.graph.id)).toBe(false);
  expect(await keyCan(f, "knowledgeGraph.manage", foreign.graph.id)).toBe(false);
  expect(
    await can({ type: "apiKey", id: f.key.id }, "knowledgeGraphOrganization.read", {
      type: "knowledgeGraphOrganization",
      id: foreign.organization.id,
    })
  ).toBe(false);
});

test("generic workspace management and organization access settings grant no graph scopes", async () => {
  const f = await fixture({ workspacePermission: "manage" });
  const result = await mcp(f);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("The existing workspace key was refused");
  expect(result.authInfo.scopes).toContain("surveys:write");
  expect(result.authInfo.scopes.filter((scope) => scope.startsWith("knowledgeGraphs:"))).toEqual([]);
  expect(await keyCan(f, "knowledgeGraph.read", f.graph.id)).toBe(false);
});

test("Knowledge Graphs write does not need workspace write, and workspace write cannot widen a graph read", async () => {
  const readWorkspace = await fixture({
    workspacePermission: "read",
    knowledgeGraphs: { read: true, write: true },
  });
  const manager = await mcp(readWorkspace);
  if (!manager.ok) throw new Error("The Knowledge Graphs manager was refused");
  expect(manager.authInfo.scopes).toContain("knowledgeGraphs:write");
  expect(manager.authInfo.scopes).not.toContain("surveys:write");
  expect(await keyCan(readWorkspace, "knowledgeGraph.manage", readWorkspace.graph.id)).toBe(true);
  expect(
    await can({ type: "apiKey", id: readWorkspace.key.id }, "knowledgeGraphOrganization.create", {
      type: "knowledgeGraphOrganization",
      id: readWorkspace.organization.id,
    })
  ).toBe(true);
  const managedWorkspace = await fixture({
    workspacePermission: "manage",
    knowledgeGraphs: { read: true, write: false },
  });
  const reader = await mcp(managedWorkspace);
  if (!reader.ok) throw new Error("The Knowledge Graphs reader was refused");
  expect(reader.authInfo.scopes).toContain("surveys:write");
  expect(reader.authInfo.scopes).toContain("knowledgeGraphs:read");
  expect(reader.authInfo.scopes).not.toContain("knowledgeGraphs:write");
  expect(await keyCan(managedWorkspace, "knowledgeGraph.manage", managedWorkspace.graph.id)).toBe(false);
});

test("an archived graph is unreadable, and clearing the flag or revoking the key removes graph-only authentication", async () => {
  const f = await fixture({ knowledgeGraphs: { read: true, write: false } });
  expect((await mcp(f)).ok).toBe(true);
  await prisma.knowledgeGraph.update({ where: { id: f.graph.id }, data: { archivedAt: new Date() } });
  await synchronizeAuthzedIntegrationFixture();
  expect(await keyCan(f, "knowledgeGraph.read", f.graph.id)).toBe(false);
  // The flag, not any one graph, authenticates a graph-only key.
  expect((await mcp(f)).ok).toBe(true);
  await prisma.apiKey.update({
    where: { id: f.key.id },
    data: { organizationAccess: { accessControl: { read: false, write: false } } },
  });
  expect(await authenticateApiKeyFromHeaders(f.headers, { allowKnowledgeGraphOnlyApiKey: true })).toBeNull();
  expect((await mcp(f)).ok).toBe(false);
  await prisma.apiKey.delete({ where: { id: f.key.id } });
  expect(await authenticateApiKeyFromHeaders(f.headers, { allowKnowledgeGraphOnlyApiKey: true })).toBeNull();
});

test("Access Control-only keys get organization write without workspace or Knowledge Graph write", async () => {
  const f = await fixture({ accessControl: true });
  const result = await mcp(f);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("The organization Access Control key was refused");
  expect(result.authInfo.scopes).toContain("surveys:read");
  expect(result.authInfo.scopes.filter((scope) => scope.endsWith(":write"))).toEqual(["organization:write"]);
  expect(result.authInfo.scopes.filter((scope) => scope.startsWith("knowledgeGraphs:"))).toEqual([]);
  expect(await keyCan(f, "knowledgeGraph.read", f.graph.id)).toBe(false);
});
