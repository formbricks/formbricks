import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { migrationContext } from "@/integration/migration-context";
import { resetDb } from "@/integration/reset-db";
import { MCP_OAUTH_SCOPES } from "@/modules/auth/lib/oauth-urls";
// The data migrations under test (auto-discovered by the migration runner at deploy).
import { grantOrganizationWriteScope } from "../../../packages/database/migration/20261209140000_grant_organization_write_scope/migration";
import { grantOrganizationWriteScopeToClients } from "../../../packages/database/migration/20261209140001_grant_organization_write_scope_to_clients/migration";
import { grantKnowledgeGraphScopes } from "../../../packages/database/migration/20261214110013_grant_knowledge_graph_scopes/migration";

/**
 * ENG-7746 against real Postgres: the two repairs that let upgraded instances grant `organization:write`,
 * the write scope the contact directory tools added to the once read-only `organization` family. Same
 * shape as the `audience:write` suite: write goes only to clients that hold a write scope.
 *
 * The runner supplies `run` with its interactive transaction; here the autocommit client stands in (`migrationContext`).
 */
const runResourceGrant = () => grantOrganizationWriteScope.run!(migrationContext);
const runClientGrant = () => grantOrganizationWriteScopeToClients.run!(migrationContext);

/** What an upgraded instance holds after ENG-7479 and the `audience:write` repair, before this change. */
const PRE_ORGANIZATION_WRITE_SCOPES = [
  "openid",
  "profile",
  "email",
  "offline_access",
  "surveys:read",
  "surveys:write",
  "workflows:read",
  "workflows:write",
  "feedbackRecords:read",
  "feedbackRecords:write",
  "responses:read",
  "responses:write",
  "dashboards:read",
  "dashboards:write",
  "audience:read",
  "audience:write",
  "organization:read",
];

const MCP_IDENTIFIER = "https://app.example.com/api/mcp";

const seedResource = (identifier: string, allowedScopes: string[]) =>
  prisma.oauthResource.create({ data: { identifier, name: "Formbricks MCP", allowedScopes } });

const resourceScopesOf = async (identifier: string): Promise<string[]> =>
  (await prisma.oauthResource.findUniqueOrThrow({ where: { identifier }, select: { allowedScopes: true } }))
    .allowedScopes;

let seq = 0;
const seedClient = async (scopes: string[], extra: { skipConsent?: boolean } = {}): Promise<string> => {
  seq += 1;
  const clientId = `eng7746-org-client-${seq}`;
  await prisma.oauthClient.create({
    data: { clientId, redirectUris: ["http://127.0.0.1:33418/callback"], scopes, ...extra },
  });
  return clientId;
};

const clientScopesOf = async (clientId: string): Promise<string[]> =>
  (await prisma.oauthClient.findUniqueOrThrow({ where: { clientId }, select: { scopes: true } })).scopes;

describe("ENG-7746 organization write scope grant on the MCP resource", () => {
  beforeEach(async () => {
    await resetDb();
  });

  test("appends organization:write to an upgraded row, keeping its order", async () => {
    await seedResource(MCP_IDENTIFIER, PRE_ORGANIZATION_WRITE_SCOPES);

    await runResourceGrant();

    expect(await resourceScopesOf(MCP_IDENTIFIER)).toEqual([
      ...PRE_ORGANIZATION_WRITE_SCOPES,
      "organization:write",
    ]);
  });

  test("leaves the row able to grant every scope the app advertises", async () => {
    await seedResource(MCP_IDENTIFIER, PRE_ORGANIZATION_WRITE_SCOPES);

    await runResourceGrant();

    await grantKnowledgeGraphScopes.run!(migrationContext);

    const allowed = new Set(await resourceScopesOf(MCP_IDENTIFIER));
    expect(MCP_OAUTH_SCOPES.filter((scope) => !allowed.has(scope))).toEqual([]);
  });

  test("also appends organization:read to a row that missed its grant", async () => {
    const withoutOrganization = PRE_ORGANIZATION_WRITE_SCOPES.filter(
      (scope) => scope !== "organization:read"
    );
    await seedResource(MCP_IDENTIFIER, withoutOrganization);

    await runResourceGrant();

    expect(await resourceScopesOf(MCP_IDENTIFIER)).toEqual([
      ...withoutOrganization,
      "organization:read",
      "organization:write",
    ]);
  });

  test("is idempotent and leaves a non-MCP resource alone", async () => {
    const other = "https://app.example.com/api/something-else";
    await seedResource(MCP_IDENTIFIER, PRE_ORGANIZATION_WRITE_SCOPES);
    await seedResource(other, ["surveys:read"]);

    await runResourceGrant();
    const afterFirst = await resourceScopesOf(MCP_IDENTIFIER);
    await runResourceGrant();

    expect(await resourceScopesOf(MCP_IDENTIFIER)).toEqual(afterFirst);
    expect(await resourceScopesOf(other)).toEqual(["surveys:read"]);
  });

  test("is a no-op on a fresh database", async () => {
    await expect(runResourceGrant()).resolves.not.toThrow();
    expect(await prisma.oauthResource.count()).toBe(0);
  });
});

describe("ENG-7746 organization write scope grant on registered clients", () => {
  beforeEach(async () => {
    await resetDb();
  });

  test("a client registered with the previous defaults gains organization:write, appended", async () => {
    const clientId = await seedClient(PRE_ORGANIZATION_WRITE_SCOPES);

    await runClientGrant();

    expect(await clientScopesOf(clientId)).toEqual([...PRE_ORGANIZATION_WRITE_SCOPES, "organization:write"]);
  });

  test("a client holding any MCP write scope gains it; a read-only client does not", async () => {
    const writer = await seedClient(["workflows:write"]);
    const readOnly = await seedClient(["organization:read", "dashboards:read", "offline_access"]);

    await runClientGrant();

    expect(await clientScopesOf(writer)).toEqual(["workflows:write", "organization:write"]);
    expect(await clientScopesOf(readOnly)).toEqual([
      "organization:read",
      "dashboards:read",
      "offline_access",
    ]);
  });

  test("a skipConsent client is left exactly as it was", async () => {
    // The provider issues a skipConsent client a code before any consent check, so widening it would
    // hand out contact directory writes with no prompt. Drop the clause and this goes red.
    const clientId = await seedClient(PRE_ORGANIZATION_WRITE_SCOPES, { skipConsent: true });

    await runClientGrant();

    expect(await clientScopesOf(clientId)).toEqual(PRE_ORGANIZATION_WRITE_SCOPES);
  });

  test("is idempotent", async () => {
    const clientId = await seedClient(PRE_ORGANIZATION_WRITE_SCOPES);

    await runClientGrant();
    await runClientGrant();

    expect((await clientScopesOf(clientId)).filter((scope) => scope === "organization:write")).toHaveLength(
      1
    );
  });

  test("is a no-op on a fresh database", async () => {
    await expect(runClientGrant()).resolves.not.toThrow();
    expect(await prisma.oauthClient.count()).toBe(0);
  });
});
