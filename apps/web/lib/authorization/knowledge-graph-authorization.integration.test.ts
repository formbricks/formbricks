import { beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { can } from "@/lib/authorization";
import { getAuthzedClient } from "@/lib/authzed/client";
import { drainAuthzedOutbox } from "@/lib/authzed/outbox-processor";
import { getKnowledgeGraphs } from "@/modules/ee/knowledge-graphs/lib/service";

beforeEach(async () => {
  await resetDb();
});

test("durable source events grant graph access without an operator backfill", async () => {
  const organization = await prisma.organization.create({ data: { name: "Graph event delivery" } });
  const owner = await prisma.user.create({ data: { name: "Owner", email: "delivery@graph-auth.test" } });
  await prisma.membership.create({
    data: { organizationId: organization.id, userId: owner.id, role: "owner", accepted: true },
  });
  const [graph] = await getKnowledgeGraphs(organization.id);
  expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0, deadLettered: 0 });
  expect(
    await can({ type: "user", id: owner.id }, "knowledgeGraph.read", {
      type: "knowledgeGraph",
      id: graph.id,
    })
  ).toBe(true);
  expect(
    await can({ type: "user", id: owner.id }, "knowledgeGraphOrganization.create", {
      type: "knowledgeGraphOrganization",
      id: organization.id,
    })
  ).toBe(true);
});

test("source repair replaces a forged graph parent and removes graph resources after organization deletion", async () => {
  const organization = await prisma.organization.create({ data: { name: "Correct graph owner" } });
  const foreign = await prisma.organization.create({ data: { name: "Wrong graph owner" } });
  const owner = await prisma.user.create({ data: { name: "Owner", email: "parent@graph-auth.test" } });
  const outsider = await prisma.user.create({ data: { name: "Other", email: "other@graph-auth.test" } });
  await prisma.membership.createMany({
    data: [
      { organizationId: organization.id, userId: owner.id, role: "owner", accepted: true },
      { organizationId: foreign.id, userId: outsider.id, role: "owner", accepted: true },
    ],
  });
  const [graph] = await getKnowledgeGraphs(organization.id);
  await synchronizeAuthzedIntegrationFixture();
  const client = getAuthzedClient();
  await client.deleteRelationships({ resourceType: "knowledge_graph", resourceId: graph.id });
  await client.writeRelationships([
    {
      operation: "touch",
      relationship: {
        resource: { objectType: "knowledge_graph", objectId: graph.id },
        relation: "organization",
        subject: { objectType: "organization", objectId: foreign.id },
      },
    },
  ]);
  const resource = { type: "knowledgeGraph", id: graph.id } as const;
  expect(await can({ type: "user", id: outsider.id }, "knowledgeGraph.read", resource)).toBe(true);
  await synchronizeAuthzedIntegrationFixture();
  expect(await can({ type: "user", id: owner.id }, "knowledgeGraph.read", resource)).toBe(true);
  expect(await can({ type: "user", id: outsider.id }, "knowledgeGraph.read", resource)).toBe(false);

  await prisma.organization.delete({ where: { id: organization.id } });
  await synchronizeAuthzedIntegrationFixture();
  for (const [resourceType, resourceId] of [
    ["knowledge_graph", graph.id],
    ["knowledge_graph_organization", organization.id],
  ]) {
    expect(await client.readRelationships({ filter: { resourceType, resourceId }, limit: 10 })).toMatchObject(
      { relationships: [] }
    );
  }
});

test("the applying source audit repairs missing graph and creation permissions without a new write event", async () => {
  const organization = await prisma.organization.create({ data: { name: "Graph source repair" } });
  const owner = await prisma.user.create({ data: { name: "Owner", email: "repair@graph-auth.test" } });
  await prisma.membership.create({
    data: { organizationId: organization.id, userId: owner.id, role: "owner", accepted: true },
  });
  const [graph] = await getKnowledgeGraphs(organization.id);
  await synchronizeAuthzedIntegrationFixture();
  const actor = { type: "user", id: owner.id } as const;
  const resource = { type: "knowledgeGraph", id: graph.id } as const;
  expect(await can(actor, "knowledgeGraph.read", resource)).toBe(true);
  await getAuthzedClient().deleteRelationships({ resourceType: "knowledge_graph", resourceId: graph.id });
  await getAuthzedClient().deleteRelationships({
    resourceType: "knowledge_graph_organization",
    resourceId: organization.id,
  });
  expect(await can(actor, "knowledgeGraph.read", resource)).toBe(false);
  await synchronizeAuthzedIntegrationFixture();
  expect(await can(actor, "knowledgeGraph.read", resource)).toBe(true);
  expect(
    await can(actor, "knowledgeGraphOrganization.create", {
      type: "knowledgeGraphOrganization",
      id: organization.id,
    })
  ).toBe(true);
});

test("graph authority belongs to organization administrators and is not inherited from workspace or access-control management", async () => {
  const organization = await prisma.organization.create({ data: { name: "Graph authority" } });
  const foreign = await prisma.organization.create({ data: { name: "Another organization" } });
  const workspace = await prisma.workspace.create({
    data: { organizationId: organization.id, name: "Shared" },
  });
  const owner = await prisma.user.create({ data: { name: "Owner", email: "owner@graph-auth.test" } });
  const manager = await prisma.user.create({ data: { name: "Manager", email: "manager@graph-auth.test" } });
  const workspaceManager = await prisma.user.create({
    data: { name: "Workspace manager", email: "workspace@graph-auth.test" },
  });
  await prisma.membership.createMany({
    data: [
      { organizationId: organization.id, userId: owner.id, role: "owner", accepted: true },
      { organizationId: organization.id, userId: manager.id, role: "manager", accepted: true },
      { organizationId: organization.id, userId: workspaceManager.id, role: "member", accepted: true },
    ],
  });
  const team = await prisma.team.create({
    data: { organizationId: organization.id, name: "Workspace managers" },
  });
  await prisma.teamUser.create({
    data: { teamId: team.id, userId: workspaceManager.id, role: "contributor" },
  });
  await prisma.workspaceTeam.create({
    data: { teamId: team.id, workspaceId: workspace.id, permission: "manage" },
  });
  const key = await prisma.apiKey.create({
    data: {
      organizationId: organization.id,
      label: "Generic administration",
      hashedKey: "synthetic-hash",
      organizationAccess: { accessControl: { read: true, write: true } },
      apiKeyWorkspaces: { create: { workspaceId: workspace.id, permission: "manage" } },
    },
  });
  const [graph] = await getKnowledgeGraphs(organization.id);
  const [foreignGraph] = await getKnowledgeGraphs(foreign.id);
  await synchronizeAuthzedIntegrationFixture();
  expect(
    await can({ type: "user", id: workspaceManager.id }, "workspace.manage", {
      type: "workspace",
      id: workspace.id,
    })
  ).toBe(true);
  expect(
    await can({ type: "apiKey", id: key.id }, "organization.manage_access", {
      type: "organization",
      id: organization.id,
    })
  ).toBe(true);
  for (const id of [owner.id, manager.id]) {
    expect(
      await can({ type: "user", id }, "knowledgeGraph.read", { type: "knowledgeGraph", id: graph.id })
    ).toBe(true);
    expect(
      await can({ type: "user", id }, "knowledgeGraph.manage", { type: "knowledgeGraph", id: graph.id })
    ).toBe(true);
    expect(
      await can({ type: "user", id }, "knowledgeGraphOrganization.create", {
        type: "knowledgeGraphOrganization",
        id: organization.id,
      })
    ).toBe(true);
    expect(
      await can({ type: "user", id }, "knowledgeGraph.read", { type: "knowledgeGraph", id: foreignGraph.id })
    ).toBe(false);
  }
  for (const actor of [
    { type: "user", id: workspaceManager.id },
    { type: "apiKey", id: key.id },
  ] as const) {
    expect(await can(actor, "knowledgeGraph.manage", { type: "knowledgeGraph", id: graph.id })).toBe(false);
    expect(
      await can(actor, "knowledgeGraphOrganization.create", {
        type: "knowledgeGraphOrganization",
        id: organization.id,
      })
    ).toBe(false);
  }
});
