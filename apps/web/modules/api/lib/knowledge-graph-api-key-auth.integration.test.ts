import { NextRequest } from "next/server";
import { afterAll, beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { can } from "@/lib/authorization";
import { setApiKeyKnowledgeGraphAccess } from "@/modules/ee/knowledge-graphs/lib/credential-access";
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

const fixture = async (workspacePermission?: "read" | "manage", accessControl = false) => {
  const organization = await prisma.organization.create({ data: { name: "Scoped graph key" } });
  const issuer = await prisma.user.create({
    data: { name: "Issuer", email: `key-issuer-${organization.id}@example.com` },
  });
  const workspace = await prisma.workspace.create({
    data: { name: "Key workspace", organizationId: organization.id },
  });
  const graph = await prisma.knowledgeGraph.create({
    data: { organizationId: organization.id, name: "Selected context" },
  });
  const key = await createApiKey(organization.id, issuer.id, {
    label: "Explicit graph key",
    organizationAccess: { accessControl: { read: accessControl, write: accessControl } },
    workspacePermissions: workspacePermission
      ? [{ workspaceId: workspace.id, permission: workspacePermission }]
      : [],
  });
  await synchronizeAuthzedIntegrationFixture();
  return { organization, graph, key, workspace, headers: new Headers({ "x-api-key": key.actualKey }) };
};
type TFixture = Awaited<ReturnType<typeof fixture>>;
const select = (f: TFixture, permission: "read" | "manage", canCreate = false) =>
  setApiKeyKnowledgeGraphAccess(f.organization.id, f.key.id, {
    expectedUpdatedAt: null,
    canCreate,
    grants: [{ graphId: f.graph.id, permission }],
  });
const mcp = (f: TFixture) =>
  authenticateMcpRequest(
    new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: f.headers,
    })
  );

test("a graph-only key authenticates only on opted-in surfaces and gets only its named graph read scope", async () => {
  const f = await fixture();
  await select(f, "read");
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
  expect(
    await can({ type: "apiKey", id: f.key.id }, "knowledgeGraph.read", {
      type: "knowledgeGraph",
      id: f.graph.id,
    })
  ).toBe(true);
  expect(
    await can({ type: "apiKey", id: f.key.id }, "workspace.read", { type: "workspace", id: f.workspace.id })
  ).toBe(false);
});

test("generic workspace management and organization access settings grant no graph scopes", async () => {
  const f = await fixture("manage");
  const result = await mcp(f);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("The existing workspace key was refused");
  expect(result.authInfo.scopes).toContain("surveys:write");
  expect(result.authInfo.scopes.filter((scope) => scope.startsWith("knowledgeGraphs:"))).toEqual([]);
});

test("named graph management does not need workspace write, and workspace write cannot widen named read", async () => {
  const readWorkspace = await fixture("read");
  await select(readWorkspace, "manage");
  const manager = await mcp(readWorkspace);
  if (!manager.ok) throw new Error("The named graph manager was refused");
  expect(manager.authInfo.scopes).toContain("knowledgeGraphs:write");
  expect(manager.authInfo.scopes).not.toContain("surveys:write");
  const managedWorkspace = await fixture("manage");
  await select(managedWorkspace, "read");
  const reader = await mcp(managedWorkspace);
  if (!reader.ok) throw new Error("The named graph reader was refused");
  expect(reader.authInfo.scopes).toContain("surveys:write");
  expect(reader.authInfo.scopes).toContain("knowledgeGraphs:read");
  expect(reader.authInfo.scopes).not.toContain("knowledgeGraphs:write");
});

test("an explicit creation-only key can authenticate without access to any existing graph", async () => {
  const f = await fixture();
  await setApiKeyKnowledgeGraphAccess(f.organization.id, f.key.id, {
    expectedUpdatedAt: null,
    canCreate: true,
    grants: [],
  });
  const result = await mcp(f);
  if (!result.ok) throw new Error("The graph creator was refused");
  expect(result.authInfo.scopes).toEqual(["knowledgeGraphs:read", "knowledgeGraphs:write"]);
  expect(
    await can({ type: "apiKey", id: f.key.id }, "knowledgeGraphOrganization.create", {
      type: "knowledgeGraphOrganization",
      id: f.organization.id,
    })
  ).toBe(true);
  expect(
    await can({ type: "apiKey", id: f.key.id }, "knowledgeGraph.read", {
      type: "knowledgeGraph",
      id: f.graph.id,
    })
  ).toBe(false);
});

test("archiving the last selected graph or revoking its key removes graph-only authentication", async () => {
  const f = await fixture();
  await select(f, "manage");
  expect((await mcp(f)).ok).toBe(true);
  // Only this key's graph is archived; creation capability was never granted.
  await prisma.knowledgeGraph.update({ where: { id: f.graph.id }, data: { archivedAt: new Date() } });
  expect(await authenticateApiKeyFromHeaders(f.headers, { allowKnowledgeGraphOnlyApiKey: true })).toBeNull();
  expect((await mcp(f)).ok).toBe(false);
  await prisma.apiKey.delete({ where: { id: f.key.id } });
  expect(await authenticateApiKeyFromHeaders(f.headers, { allowKnowledgeGraphOnlyApiKey: true })).toBeNull();
});

test("Access Control-only keys get organization write without workspace or Knowledge Graph write", async () => {
  const f = await fixture(undefined, true);
  const result = await mcp(f);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("The organization Access Control key was refused");
  expect(result.authInfo.scopes).toContain("surveys:read");
  expect(result.authInfo.scopes.filter((scope) => scope.endsWith(":write"))).toEqual(["organization:write"]);
  expect(result.authInfo.scopes.filter((scope) => scope.startsWith("knowledgeGraphs:"))).toEqual([]);
});
