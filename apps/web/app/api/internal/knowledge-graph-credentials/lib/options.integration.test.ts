import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { Session } from "@formbricks/types/auth";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { can } from "@/lib/authorization";
import { listKnowledgeGraphCredentialOptionsOperation } from "./options";

const licenseAuthority = vi.hoisted(() => ({ datasets: true }));
vi.mock("@/modules/ee/license-check/lib/license", () => ({
  getEnterpriseLicense: async () => ({
    active: true,
    status: "active",
    features: { feedbackDirectories: licenseAuthority.datasets, accessControl: true },
  }),
}));
beforeEach(async () => {
  licenseAuthority.datasets = true;
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});

test("API key choices are paged metadata from the receiving organization and never include key material", async () => {
  const organization = await prisma.organization.create({ data: { name: "Key issuer" } });
  const owner = await prisma.user.create({ data: { name: "Issuer", email: "key-issuer@example.com" } });
  await prisma.membership.create({
    data: { organizationId: organization.id, userId: owner.id, role: "owner", accepted: true },
  });
  await prisma.apiKey.createMany({
    data: Array.from({ length: 21 }, (_, index) => ({
      organizationId: organization.id,
      label: `Product integration ${index}`,
      hashedKey: `PRIVATE-SYNTHETIC-HASH-${index}`,
    })),
  });
  const foreign = await prisma.organization.create({ data: { name: "Other key issuer" } });
  await prisma.apiKey.create({
    data: { organizationId: foreign.id, label: "PRIVATE-FOREIGN-KEY", hashedKey: "PRIVATE-FOREIGN-HASH" },
  });
  await synchronizeAuthzedIntegrationFixture();
  const authentication: Session = { user: { id: owner.id }, expires: "2099-01-01T00:00:00.000Z" };
  const params = {
    authentication,
    organizationId: organization.id,
    type: "apiKey" as const,
    search: "",
    requestId: "key-options-native",
  };
  const first = await listKnowledgeGraphCredentialOptionsOperation(params);
  expect(first.status).toBe(200);
  const { data: page } = await first.json();
  expect(page.items).toHaveLength(20);
  expect(page.nextCursor).toEqual(expect.any(String));
  const next = await listKnowledgeGraphCredentialOptionsOperation({ ...params, after: page.nextCursor });
  expect(next.status).toBe(200);
  const { data: last } = await next.json();
  expect(last.items).toHaveLength(1);
  expect(last.nextCursor).toBeNull();
  const all = [...page.items, ...last.items];
  expect(new Set(all.map(({ id }) => id)).size).toBe(21);
  expect(all.map(({ name }) => name).sort()).toEqual(
    Array.from({ length: 21 }, (_, index) => `Product integration ${index}`).sort()
  );
  expect(Object.keys(all[0]).sort()).toEqual(["id", "name"]);
  expect(JSON.stringify(all)).not.toContain("PRIVATE-");
  const filtered = await listKnowledgeGraphCredentialOptionsOperation({
    ...params,
    search: "INTEGRATION 20",
  });
  expect(filtered.status).toBe(200);
  expect(await filtered.json()).toMatchObject({
    data: { items: [{ name: "Product integration 20" }], nextCursor: null },
  });
});
afterAll(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});

test("an issuer can select only their own OAuth connections, including a connection with no client name", async () => {
  const organization = await prisma.organization.create({ data: { name: "Graph administrator" } });
  const owner = await prisma.user.create({ data: { name: "Issuer", email: "graph-issuer@example.com" } });
  const other = await prisma.user.create({
    data: { name: "Another administrator", email: "other-issuer@example.com" },
  });
  await prisma.membership.createMany({
    data: [owner.id, other.id].map((userId) => ({
      organizationId: organization.id,
      userId,
      role: "owner",
      accepted: true,
    })),
  });
  const client = await prisma.oauthClient.create({
    data: { clientId: "own-graph-client", name: "Own graph connection", redirectUris: [] },
  });
  const unnamed = await prisma.oauthClient.create({
    data: { clientId: "unnamed-graph-client", redirectUris: [] },
  });
  const foreignClient = await prisma.oauthClient.create({
    data: { clientId: "foreign-graph-client", name: "PRIVATE-OTHER-CONNECTION", redirectUris: [] },
  });
  const own = await prisma.mcpGrant.create({ data: { userId: owner.id, clientId: client.clientId } });
  const ownUnnamed = await prisma.mcpGrant.create({ data: { userId: owner.id, clientId: unnamed.clientId } });
  await prisma.mcpGrant.create({ data: { userId: other.id, clientId: foreignClient.clientId } });
  await synchronizeAuthzedIntegrationFixture();
  expect(
    await can({ type: "user", id: owner.id }, "organization.manage", {
      type: "organization",
      id: organization.id,
    })
  ).toBe(true);
  const authentication: Session = { user: { id: owner.id }, expires: "2099-01-01T00:00:00.000Z" };
  const response = await listKnowledgeGraphCredentialOptionsOperation({
    authentication,
    organizationId: organization.id,
    type: "mcpGrant",
    search: "",
    requestId: "credential-options-native",
  });
  expect(response.status).toBe(200);
  const { data } = await response.json();
  expect(data.nextCursor).toBeNull();
  const searched = await listKnowledgeGraphCredentialOptionsOperation({
    authentication,
    organizationId: organization.id,
    type: "mcpGrant",
    search: "UNNAMED-GRAPH",
    requestId: "mcp-search-native",
  });
  expect(searched.status).toBe(200);
  expect(await searched.json()).toEqual({
    data: { items: [{ id: ownUnnamed.id, name: "unnamed-graph-client" }], nextCursor: null },
  });
  expect(data.items).toEqual(
    [
      { id: own.id, name: "Own graph connection" },
      { id: ownUnnamed.id, name: "unnamed-graph-client" },
    ].sort((a, b) => a.id.localeCompare(b.id))
  );
});

test.each(["owner", "manager", "member", "billing"] as const)(
  "credential choices require organization administration: %s",
  async (role) => {
    const organization = await prisma.organization.create({ data: { name: "Credential options roles" } });
    const user = await prisma.user.create({ data: { name: "Viewer", email: "options-role@example.com" } });
    await prisma.membership.create({
      data: { organizationId: organization.id, userId: user.id, role, accepted: true },
    });
    await synchronizeAuthzedIntegrationFixture();
    const authentication: Session = { user: { id: user.id }, expires: "2099-01-01T00:00:00.000Z" };
    const params = {
      authentication,
      organizationId: organization.id,
      type: "apiKey" as const,
      search: "",
      requestId: "role-options-native",
    };
    expect((await listKnowledgeGraphCredentialOptionsOperation(params)).status).toBe(
      role === "owner" || role === "manager" ? 200 : 403
    );
    expect(
      (await listKnowledgeGraphCredentialOptionsOperation({ ...params, authentication: null })).status
    ).toBe(401);
    if (role === "owner") {
      licenseAuthority.datasets = false;
      expect((await listKnowledgeGraphCredentialOptionsOperation(params)).status).toBe(403);
    }
  }
);
