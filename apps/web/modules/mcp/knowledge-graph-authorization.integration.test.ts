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
import { withRequestScope } from "@/lib/request-scope";
import { MCP_OAUTH_SCOPES, getMcpResourceUrl } from "@/modules/auth/lib/oauth-urls";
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

// As the MCP route calls it: inside the scope of the request.
const request = withRequestScope((mcpRequest: NextRequest, f: TFixture, graphId: string) =>
  handleAuthenticatedMcpRequest(mcpRequest, async () => Response.json(await decisions(f, graphId)))
);
const requestGraph = (f: TFixture, graphId = f.graph.id) =>
  request(
    new NextRequest(`${BASE_URL}/api/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${f.token}` },
    }),
    f,
    graphId
  );

/** Only selected organizations: the grant reaches the given organizations and nothing else. */
const selectOrganizations = async (f: TFixture, organizationIds: ReadonlyArray<string>) => {
  await prisma.mcpGrant.update({ where: { id: f.connection.id }, data: { access: "organizations" } });
  await prisma.mcpGrantOrganization.createMany({
    data: organizationIds.map((organizationId) => ({ grantId: f.connection.id, organizationId })),
  });
  await synchronizeAuthzedIntegrationFixture();
};

const OWNER = { read: true, manage: true, discover: true, create: true, workspace: true };
const NOTHING = { read: false, manage: false, discover: false, create: false };

test("an All access OAuth token holds the owner's own graph authority", async () => {
  const f = await fixture();
  const response = await requestGraph(f);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(OWNER);
  const other = await prisma.knowledgeGraph.create({
    data: { organizationId: f.organization.id, name: "Second graph" },
  });
  await synchronizeAuthzedIntegrationFixture();
  expect(await (await requestGraph(f, other.id)).json()).toMatchObject({ read: true, manage: true });
});

test("a grant that selects organizations reaches only their graphs, even where the user owns others", async () => {
  const f = await fixture();
  const other = await prisma.organization.create({ data: { name: "Other owned organization" } });
  await prisma.membership.create({
    data: { userId: f.userId, organizationId: other.id, role: "owner", accepted: true },
  });
  const [otherGraph] = await getKnowledgeGraphs(other.id);
  await selectOrganizations(f, [f.organization.id]);
  expect(await (await requestGraph(f)).json()).toEqual(OWNER);
  expect(await (await requestGraph(f, otherGraph.id)).json()).toMatchObject({ read: false, manage: false });
});

test("selected workspace reach never reaches the organization's graphs", async () => {
  const f = await fixture();
  await prisma.mcpGrant.update({ where: { id: f.connection.id }, data: { access: "workspaces" } });
  await prisma.mcpGrantWorkspace.create({
    data: { grantId: f.connection.id, workspaceId: f.workspace.id },
  });
  await synchronizeAuthzedIntegrationFixture();
  expect(await (await requestGraph(f)).json()).toEqual({ ...NOTHING, workspace: true });
});

test("a graph in another organization stays out of reach even for an All access grant", async () => {
  const f = await fixture();
  const foreign = await prisma.organization.create({ data: { name: "Foreign graph owner" } });
  const [foreignGraph] = await getKnowledgeGraphs(foreign.id);
  await synchronizeAuthzedIntegrationFixture();
  expect(await (await requestGraph(f, foreignGraph.id)).json()).toMatchObject({ read: false, manage: false });
});

test("role changes revoke graph access and revoking the connection rejects its token", async () => {
  const f = await fixture();
  await selectOrganizations(f, [f.organization.id]);
  expect(await (await requestGraph(f)).json()).toMatchObject({ read: true, manage: true, create: true });
  await prisma.membership.update({
    where: { userId_organizationId: { userId: f.userId, organizationId: f.organization.id } },
    data: { role: "member" },
  });
  await synchronizeAuthzedIntegrationFixture();
  expect(await (await requestGraph(f)).json()).toMatchObject(NOTHING);
  await prisma.mcpGrant.delete({ where: { id: f.connection.id } });
  expect((await requestGraph(f)).status).toBe(401);
});

test("an MCP user check without trusted OAuth credential context fails closed, while app access remains", async () => {
  const f = await fixture();
  expect(await decisions(f)).toMatchObject({ read: true, manage: true, create: true });
  expect(await withAuthorizationSurface("mcp", () => decisions(f))).toMatchObject(NOTHING);
});

test("a schema without the MCP graph permissions denies a selected-organizations grant and recovers after repair", async () => {
  const f = await fixture();
  await selectOrganizations(f, [f.organization.id]);
  const client = getAuthzedClient();
  const { schemaText } = await client.readSchema();
  const reachPermissions = /^\s*permission mcp_(?:read|manage|create)\b.*$/gm;
  expect(schemaText.match(reachPermissions)).toHaveLength(4);
  const prior = schemaText.replace(reachPermissions, "");
  expect(prior).not.toBe(schemaText);
  try {
    await client.writeSchema(prior);
    expect(await (await requestGraph(f)).json()).toEqual({ ...NOTHING, workspace: true });
  } finally {
    await client.writeSchema(schemaText);
  }
  expect(await (await requestGraph(f)).json()).toEqual(OWNER);
});
