import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { Session } from "@formbricks/types/auth";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { can } from "@/lib/authorization";
import {
  getApiKeyKnowledgeGraphAccess,
  getMcpKnowledgeGraphAccess,
} from "@/modules/ee/knowledge-graphs/lib/credential-access";
import { getKnowledgeGraphs } from "@/modules/ee/knowledge-graphs/lib/service";
import { readKnowledgeGraphCredentialOperation, updateKnowledgeGraphCredentialOperation } from "./operations";

// The external license authority is synthetic; PostgreSQL, authorization and grant projection are real.
const licenseAuthority = vi.hoisted(() => ({ datasets: true, active: true }));
vi.mock("@/modules/ee/license-check/lib/license", () => ({
  getEnterpriseLicense: async () => ({
    active: licenseAuthority.active,
    status: licenseAuthority.active ? "active" : "expired",
    features: { feedbackDirectories: licenseAuthority.datasets, accessControl: true },
  }),
}));

beforeEach(async () => {
  licenseAuthority.datasets = true;
  licenseAuthority.active = true;
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});
afterAll(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});

const fixture = async (role: "owner" | "manager" | "member" | "billing" = "owner") => {
  const organization = await prisma.organization.create({ data: { name: "Explicit credential issuer" } });
  const user = await prisma.user.create({
    data: { name: "Issuer", email: `issuer-${organization.id}@example.com` },
  });
  await prisma.membership.create({
    data: { organizationId: organization.id, userId: user.id, role, accepted: true },
  });
  const key = await prisma.apiKey.create({
    data: {
      organizationId: organization.id,
      label: "Explicit graphs",
      hashedKey: `synthetic-${organization.id}`,
    },
  });
  const [graph] = await getKnowledgeGraphs(organization.id);
  await synchronizeAuthzedIntegrationFixture();
  const authentication: Session = { user: { id: user.id }, expires: "2099-01-01T00:00:00.000Z" };
  const params = {
    authentication,
    organizationId: organization.id,
    credentialType: "apiKey" as const,
    credentialId: key.id,
    requestId: "synthetic-request",
  };
  return { organization, user, key, graph, params };
};

test("an owner issues, reads and revokes explicit API key graph access", async () => {
  const f = await fixture();
  const saved = await updateKnowledgeGraphCredentialOperation({
    ...f.params,
    body: {
      expectedUpdatedAt: null,
      canCreate: true,
      grants: [{ graphId: f.graph.id, permission: "manage" }],
    },
  });
  expect(saved.status).toBe(200);
  const stored = await getApiKeyKnowledgeGraphAccess(f.organization.id, f.key.id);
  expect(stored).toMatchObject({ canCreate: true, grants: [{ graphId: f.graph.id, permission: "manage" }] });
  const read = await readKnowledgeGraphCredentialOperation(f.params);
  expect(read.status).toBe(200);
  expect(await read.json()).toMatchObject({
    data: { canCreate: true, grants: [{ graphId: f.graph.id, permission: "manage" }] },
  });
  const revoked = await updateKnowledgeGraphCredentialOperation({
    ...f.params,
    body: { expectedUpdatedAt: stored.updatedAt?.toISOString() ?? null, canCreate: false, grants: [] },
  });
  expect(revoked.status).toBe(200);
  expect(await getApiKeyKnowledgeGraphAccess(f.organization.id, f.key.id)).toMatchObject({
    canCreate: false,
    grants: [],
  });
});

test.each(["manager", "member", "billing"] as const)(
  "only an organization owner or manager may issue grants: %s",
  async (role) => {
    const f = await fixture(role);
    const response = await updateKnowledgeGraphCredentialOperation({
      ...f.params,
      body: {
        expectedUpdatedAt: null,
        canCreate: true,
        grants: [{ graphId: f.graph.id, permission: "manage" }],
      },
    });
    expect(response.status).toBe(role === "manager" ? 200 : 403);
    expect((await getApiKeyKnowledgeGraphAccess(f.organization.id, f.key.id)).canCreate).toBe(
      role === "manager"
    );
  }
);

test("another organization's key and another user's OAuth connection cannot be granted access", async () => {
  const f = await fixture();
  const foreign = await prisma.organization.create({ data: { name: "Other issuer organization" } });
  const foreignKey = await prisma.apiKey.create({
    data: { organizationId: foreign.id, label: "Foreign key", hashedKey: "synthetic-foreign-issuer" },
  });
  const response = await updateKnowledgeGraphCredentialOperation({
    ...f.params,
    credentialId: foreignKey.id,
    body: {
      expectedUpdatedAt: null,
      canCreate: true,
      grants: [{ graphId: f.graph.id, permission: "manage" }],
    },
  });
  expect(response.status).toBe(404);
  expect(await getApiKeyKnowledgeGraphAccess(foreign.id, foreignKey.id)).toMatchObject({
    canCreate: false,
    grants: [],
  });
  const otherUser = await prisma.user.create({
    data: { name: "Other connection owner", email: "other-connection@example.com" },
  });
  const client = await prisma.oauthClient.create({
    data: { clientId: "synthetic-issuer-client", redirectUris: [] },
  });
  const connection = await prisma.mcpGrant.create({
    data: { userId: otherUser.id, clientId: client.clientId },
  });
  const request = {
    ...f.params,
    credentialType: "mcpGrant" as const,
    credentialId: connection.id,
    body: {
      expectedUpdatedAt: null,
      canCreate: true,
      grants: [{ graphId: f.graph.id, permission: "manage" }],
    },
  };
  expect((await updateKnowledgeGraphCredentialOperation(request)).status).toBe(404);
  expect(await getMcpKnowledgeGraphAccess(f.organization.id, otherUser.id, connection.id)).toMatchObject({
    canCreate: false,
    grants: [],
  });
  const own = await prisma.mcpGrant.create({ data: { userId: f.user.id, clientId: client.clientId } });
  expect((await updateKnowledgeGraphCredentialOperation({ ...request, credentialId: own.id })).status).toBe(
    200
  );
  expect(await getMcpKnowledgeGraphAccess(f.organization.id, f.user.id, own.id)).toMatchObject({
    canCreate: true,
    grants: [{ graphId: f.graph.id, permission: "manage" }],
  });
});

test("a machine context cannot self-issue grants even when its user owns the organization", async () => {
  const f = await fixture();
  const authentication = {
    ...f.params.authentication,
    mcpCredential: { id: "synthetic-connection", userId: f.user.id },
  };
  const response = await updateKnowledgeGraphCredentialOperation({
    ...f.params,
    authentication,
    body: {
      expectedUpdatedAt: null,
      canCreate: true,
      grants: [{ graphId: f.graph.id, permission: "manage" }],
    },
  });
  expect(response.status).toBe(401);
  expect(await getApiKeyKnowledgeGraphAccess(f.organization.id, f.key.id)).toMatchObject({
    canCreate: false,
    grants: [],
  });
});

test("stale writes and foreign graph selections leave existing grants unchanged", async () => {
  const f = await fixture();
  const initial = await updateKnowledgeGraphCredentialOperation({
    ...f.params,
    body: { expectedUpdatedAt: null, grants: [{ graphId: f.graph.id, permission: "read" }] },
  });
  expect(initial.status).toBe(200);
  const stored = await getApiKeyKnowledgeGraphAccess(f.organization.id, f.key.id);
  expect(
    (
      await updateKnowledgeGraphCredentialOperation({
        ...f.params,
        body: { expectedUpdatedAt: null, canCreate: true, grants: [] },
      })
    ).status
  ).toBe(409);
  const foreign = await prisma.organization.create({ data: { name: "Foreign context owner" } });
  const [graph] = await getKnowledgeGraphs(foreign.id);
  expect(
    (
      await updateKnowledgeGraphCredentialOperation({
        ...f.params,
        body: {
          expectedUpdatedAt: stored.updatedAt?.toISOString(),
          grants: [{ graphId: graph.id, permission: "manage" }],
        },
      })
    ).status
  ).toBe(403);
  expect(await getApiKeyKnowledgeGraphAccess(f.organization.id, f.key.id)).toEqual(stored);
});

test("managing an assigned workspace does not authorize credential issuance", async () => {
  const f = await fixture("member");
  const workspace = await prisma.workspace.create({
    data: { name: "Managed workspace", organizationId: f.organization.id },
  });
  const team = await prisma.team.create({
    data: { name: "Workspace managers", organizationId: f.organization.id },
  });
  await prisma.teamUser.create({ data: { teamId: team.id, userId: f.user.id, role: "admin" } });
  await prisma.workspaceTeam.create({
    data: { workspaceId: workspace.id, teamId: team.id, permission: "manage" },
  });
  await synchronizeAuthzedIntegrationFixture();
  expect(
    await can({ type: "user", id: f.user.id }, "workspace.manage", { type: "workspace", id: workspace.id })
  ).toBe(true);
  expect(
    (
      await updateKnowledgeGraphCredentialOperation({
        ...f.params,
        body: {
          expectedUpdatedAt: null,
          canCreate: true,
          grants: [{ graphId: f.graph.id, permission: "manage" }],
        },
      })
    ).status
  ).toBe(403);
  expect(await getApiKeyKnowledgeGraphAccess(f.organization.id, f.key.id)).toMatchObject({
    canCreate: false,
    grants: [],
  });
});

test.each(["inactive license", "missing Datasets feature"] as const)(
  "%s refuses issuance and reads without changing saved rights",
  async (reason) => {
    const f = await fixture();
    const initial = await updateKnowledgeGraphCredentialOperation({
      ...f.params,
      body: { expectedUpdatedAt: null, grants: [{ graphId: f.graph.id, permission: "read" }] },
    });
    expect(initial.status).toBe(200);
    const stored = await getApiKeyKnowledgeGraphAccess(f.organization.id, f.key.id);
    if (reason === "inactive license") licenseAuthority.active = false;
    else licenseAuthority.datasets = false;
    expect((await readKnowledgeGraphCredentialOperation(f.params)).status).toBe(403);
    expect(
      (
        await updateKnowledgeGraphCredentialOperation({
          ...f.params,
          body: { expectedUpdatedAt: stored.updatedAt?.toISOString(), canCreate: true, grants: [] },
        })
      ).status
    ).toBe(403);
    expect(await getApiKeyKnowledgeGraphAccess(f.organization.id, f.key.id)).toEqual(stored);
  }
);
