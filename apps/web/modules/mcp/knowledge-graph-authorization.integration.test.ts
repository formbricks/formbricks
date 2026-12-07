import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { serveJwksFromAuthHandler } from "@/integration/mcp-client";
import { BASE_URL, createUser, grant, registerClient, signIn } from "@/integration/oauth-flow";
import { resetDb } from "@/integration/reset-db";
import { can } from "@/lib/authorization";
import { withAuthorizationSurface } from "@/lib/authorization/context";
import { getAuthzedClient } from "@/lib/authzed/client";
import { MCP_OAUTH_SCOPES, getMcpResourceUrl } from "@/modules/auth/lib/oauth-urls";
import { setMcpKnowledgeGraphAccess } from "@/modules/ee/knowledge-graphs/lib/credential-access";
import { getKnowledgeGraphs } from "@/modules/ee/knowledge-graphs/lib/service";
import { handleAuthenticatedMcpRequest } from "./auth";

beforeAll(serveJwksFromAuthHandler);
beforeEach(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});
afterAll(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});

const fixture = async () => {
  await prisma.oauthResource.create({
    data: { identifier: getMcpResourceUrl(), name: "Formbricks MCP", allowedScopes: [...MCP_OAUTH_SCOPES] },
  });
  await createUser("named-graphs@example.com", "Correct-Horse1", "Graph owner");
  const { cookie, userId } = await signIn("named-graphs@example.com", "Correct-Horse1");
  const organization = await prisma.organization.create({ data: { name: "Explicit graph access" } });
  await prisma.membership.create({
    data: { userId, organizationId: organization.id, role: "owner", accepted: true },
  });
  const workspace = await prisma.workspace.create({
    data: { name: "Generic workspace", organizationId: organization.id },
  });
  const [graph] = await getKnowledgeGraphs(organization.id);
  await synchronizeAuthzedIntegrationFixture();
  const clientId = await registerClient("Named graphs");
  // This checks the central resource boundary. Per-tool family scope is tested with the KG tools.
  const token = (await grant(cookie, clientId, "surveys:read")).access_token;
  const connection = await prisma.mcpGrant.findUniqueOrThrow({
    where: { userId_clientId: { userId, clientId } },
  });
  return { userId, organization, workspace, graph, connection, token };
};
type TFixture = Awaited<ReturnType<typeof fixture>>;

const decisions = async (f: TFixture, graphId = f.graph.id) => {
  const actor = { type: "user", id: f.userId } as const;
  const resource = { type: "knowledgeGraph", id: graphId } as const;
  return {
    read: await can(actor, "knowledgeGraph.read", resource),
    manage: await can(actor, "knowledgeGraph.manage", resource),
    discover: await can(actor, "knowledgeGraphOrganization.read", {
      type: "knowledgeGraphOrganization",
      id: f.organization.id,
    }),
    create: await can(actor, "knowledgeGraphOrganization.create", {
      type: "knowledgeGraphOrganization",
      id: f.organization.id,
    }),
    workspace: await can(actor, "workspace.read", { type: "workspace", id: f.workspace.id }),
  };
};

const request = (f: TFixture, graphId = f.graph.id) =>
  handleAuthenticatedMcpRequest(
    new NextRequest(`${BASE_URL}/api/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${f.token}` },
    }),
    async () => Response.json(await decisions(f, graphId))
  );

const select = (f: TFixture, permission: "read" | "manage", canCreate = false) =>
  setMcpKnowledgeGraphAccess(f.organization.id, f.userId, f.connection.id, {
    expectedUpdatedAt: null,
    canCreate,
    grants: [{ graphId: f.graph.id, permission }],
  });

test("an All access OAuth token grants no graph authority until explicitly selected", async () => {
  const f = await fixture();
  const response = await request(f);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    read: false,
    manage: false,
    discover: false,
    create: false,
    workspace: true,
  });
});

test("named read and creation rights restrict the current owner's authority independently", async () => {
  const f = await fixture();
  const saved = await select(f, "read");
  expect(await (await request(f)).json()).toEqual({
    read: true,
    manage: false,
    discover: true,
    create: false,
    workspace: true,
  });
  await setMcpKnowledgeGraphAccess(f.organization.id, f.userId, f.connection.id, {
    expectedUpdatedAt: saved.updatedAt?.toISOString(),
    canCreate: true,
    grants: [{ graphId: f.graph.id, permission: "manage" }],
  });
  expect(await (await request(f)).json()).toEqual({
    read: true,
    manage: true,
    discover: true,
    create: true,
    workspace: true,
  });
});

test("selected workspace reach neither grants nor vetoes named graph access", async () => {
  const f = await fixture();
  await prisma.mcpGrant.update({ where: { id: f.connection.id }, data: { access: "workspaces" } });
  await synchronizeAuthzedIntegrationFixture();
  expect(await (await request(f)).json()).toEqual({
    read: false,
    manage: false,
    discover: false,
    create: false,
    workspace: false,
  });
  await select(f, "manage", true);
  expect(await (await request(f)).json()).toEqual({
    read: true,
    manage: true,
    discover: true,
    create: true,
    workspace: false,
  });
});

test("named grants cannot reach another graph even when the user owns its organization", async () => {
  const f = await fixture();
  await select(f, "manage", true);
  const other = await prisma.knowledgeGraph.create({
    data: { organizationId: f.organization.id, name: "Not selected" },
  });
  await synchronizeAuthzedIntegrationFixture();
  expect(await (await request(f, other.id)).json()).toMatchObject({ read: false, manage: false });
});

test("role changes still revoke named graph access and revoking the connection rejects its token", async () => {
  const f = await fixture();
  await select(f, "manage", true);
  expect(await (await request(f)).json()).toMatchObject({ read: true, manage: true, create: true });
  await prisma.membership.update({
    where: { userId_organizationId: { userId: f.userId, organizationId: f.organization.id } },
    data: { role: "member" },
  });
  await synchronizeAuthzedIntegrationFixture();
  expect(await (await request(f)).json()).toMatchObject({
    read: false,
    manage: false,
    discover: false,
    create: false,
  });
  await prisma.mcpGrant.delete({ where: { id: f.connection.id } });
  expect((await request(f)).status).toBe(401);
});

test("an MCP user check without trusted OAuth credential context fails closed, while app access remains", async () => {
  const f = await fixture();
  expect(await decisions(f)).toMatchObject({ read: true, manage: true, create: true });
  expect(await withAuthorizationSurface("mcp", () => decisions(f))).toMatchObject({
    read: false,
    manage: false,
    discover: false,
    create: false,
  });
});

test("a schema without named graph permissions denies only graph access and recovers after repair", async () => {
  const f = await fixture();
  await select(f, "manage", true);
  const client = getAuthzedClient();
  const { schemaText } = await client.readSchema();
  const namedPermissions = /^\s*permission mcp_(?:read|manage|create)\b.*$/gm;
  expect(schemaText.match(namedPermissions)).toHaveLength(4);
  const prior = schemaText.replace(namedPermissions, "");
  expect(prior).not.toBe(schemaText);
  try {
    await client.writeSchema(prior);
    expect(await (await request(f)).json()).toEqual({
      read: false,
      manage: false,
      discover: false,
      create: false,
      workspace: true,
    });
  } finally {
    await client.writeSchema(schemaText);
  }
  expect(await (await request(f)).json()).toEqual({
    read: true,
    manage: true,
    discover: true,
    create: true,
    workspace: true,
  });
});
