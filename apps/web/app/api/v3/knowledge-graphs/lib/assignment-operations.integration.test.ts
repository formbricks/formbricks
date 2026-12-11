import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { zKnowledgeGraphGroup } from "@formbricks/api-v3-schemas";
import { prisma } from "@formbricks/database";
import type { TAuthenticationApiKey } from "@formbricks/types/auth";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { setApiKeyKnowledgeGraphAccess } from "@/modules/ee/knowledge-graphs/lib/credential-access";
import { createKnowledgeGraph, getKnowledgeGraphs } from "@/modules/ee/knowledge-graphs/lib/service";
import {
  previewV3KnowledgeGraphAssignmentGroup,
  reassignV3KnowledgeGraphAssignmentGroup,
} from "./assignment-operations";

vi.mock("@/modules/ee/license-check/lib/license", () => ({
  getEnterpriseLicense: async () => ({
    active: true,
    status: "active",
    features: { feedbackDirectories: true, accessControl: true },
  }),
}));
beforeEach(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});
afterAll(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});
const fixture = async () => {
  const organization = await prisma.organization.create({ data: { name: "Shared graph administration" } });
  const user = await prisma.user.create({
    data: { name: "Group owner", email: `group-${organization.id}@example.com` },
  });
  await prisma.membership.create({
    data: { organizationId: organization.id, userId: user.id, role: "owner", accepted: true },
  });
  const [source] = await getKnowledgeGraphs(organization.id);
  const destination = await createKnowledgeGraph(organization.id, {
    name: "New business context",
    idempotencyKey: crypto.randomUUID(),
  });
  const workspaces = await Promise.all(
    ["A", "B"].map((name) => prisma.workspace.create({ data: { name, organizationId: organization.id } }))
  );
  const dataset = await prisma.feedbackDirectory.create({
    data: { name: "Shared feedback", organizationId: organization.id },
  });
  const detached = await prisma.feedbackDirectory.create({
    data: { name: "Detached feedback", organizationId: organization.id },
  });
  for (const workspace of workspaces)
    await prisma.feedbackDirectoryWorkspace.create({
      data: { feedbackDirectoryId: dataset.id, workspaceId: workspace.id },
    });
  await synchronizeAuthzedIntegrationFixture();
  const context = {
    organizationId: organization.id,
    authentication: { user: { id: user.id }, expires: "2099-01-01T00:00:00.000Z" },
    requestId: "native-assignment-group",
  };
  const target = { type: "workspace", id: workspaces[0].id };
  return { organization, user, source, destination, workspaces, dataset, detached, context, target };
};
test("the public group operation reviews and atomically moves the complete shared set, retaining detached context", async () => {
  const f = await fixture();
  const preview = await previewV3KnowledgeGraphAssignmentGroup({ ...f.context, body: { target: f.target } });
  expect(preview.status).toBe(200);
  const group = zKnowledgeGraphGroup.parse((await preview.json()).data);
  expect(group.workspaceIds.sort()).toEqual(f.workspaces.map((w) => w.id).sort());
  expect(group.datasetIds).toEqual([f.dataset.id]);
  const request = {
    ...f.context,
    body: { target: f.target, knowledgeGraphId: f.destination.id, expectedGroupHash: group.hash },
  };
  const moved = await reassignV3KnowledgeGraphAssignmentGroup(request);
  expect(moved.status).toBe(200);
  expect((await moved.json()).data).toMatchObject({
    knowledgeGraphId: f.destination.id,
    workspaceIds: group.workspaceIds,
  });
  expect((await reassignV3KnowledgeGraphAssignmentGroup(request)).status).toBe(200);
  expect(
    (await prisma.feedbackDirectory.findUniqueOrThrow({ where: { id: f.dataset.id } })).knowledgeGraphId
  ).toBe(f.destination.id);
  expect(
    (await prisma.feedbackDirectory.findUniqueOrThrow({ where: { id: f.detached.id } })).knowledgeGraphId
  ).toBe(f.source.id);
});
test("a changed affected set rejects the stale reviewed hash without moving any references", async () => {
  const f = await fixture();
  const preview = await previewV3KnowledgeGraphAssignmentGroup({ ...f.context, body: { target: f.target } });
  const group = zKnowledgeGraphGroup.parse((await preview.json()).data);
  const added = await prisma.workspace.create({
    data: { name: "Later workspace", organizationId: f.organization.id },
  });
  await prisma.feedbackDirectoryWorkspace.create({
    data: { feedbackDirectoryId: f.dataset.id, workspaceId: added.id },
  });
  const response = await reassignV3KnowledgeGraphAssignmentGroup({
    ...f.context,
    body: { target: f.target, knowledgeGraphId: f.destination.id, expectedGroupHash: group.hash },
  });
  expect(response.status).toBe(409);
  expect(
    (await prisma.feedbackDirectory.findUniqueOrThrow({ where: { id: f.dataset.id } })).knowledgeGraphId
  ).toBe(f.source.id);
});
test("named graph management and access-control administration do not let an API key reassign workspaces", async () => {
  const f = await fixture();
  const key = await prisma.apiKey.create({
    data: { organizationId: f.organization.id, label: "Graph manager", hashedKey: "synthetic-group-manager" },
  });
  await setApiKeyKnowledgeGraphAccess(f.organization.id, key.id, {
    expectedUpdatedAt: null,
    canCreate: true,
    grants: [f.source, f.destination].map((g) => ({ graphId: g.id, permission: "manage" })),
  });
  const authentication: TAuthenticationApiKey = {
    type: "apiKey",
    apiKeyId: key.id,
    organizationId: f.organization.id,
    workspacePermissions: f.workspaces.map((w) => ({
      workspaceId: w.id,
      workspaceName: w.name,
      permission: "manage",
    })),
    organizationAccess: { accessControl: { read: true, write: true } },
  };
  expect(
    (
      await previewV3KnowledgeGraphAssignmentGroup({
        ...f.context,
        authentication,
        body: { target: f.target },
      })
    ).status
  ).toBe(403);
});
test("an inaccessible target and a nonexistent target are indistinguishable", async () => {
  const f = await fixture();
  const foreign = await prisma.organization.create({ data: { name: "Other organization" } });
  const workspace = await prisma.workspace.create({
    data: { name: "Foreign workspace", organizationId: foreign.id },
  });
  const denied = await previewV3KnowledgeGraphAssignmentGroup({
    ...f.context,
    body: { target: { type: "workspace", id: workspace.id } },
  });
  const absent = await previewV3KnowledgeGraphAssignmentGroup({
    ...f.context,
    body: { target: { type: "workspace", id: "absentworkspaceid" } },
  });
  expect(denied.status).toBe(403);
  expect(await denied.text()).toBe(await absent.text());
});
