import { beforeEach, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { can } from "@/lib/authorization";
import { drainAuthzedOutbox } from "@/lib/authzed/outbox-processor";
import { getApiKeyKnowledgeGraphAccess, setApiKeyKnowledgeGraphAccess } from "./credential-access";
import { createKnowledgeGraph, getKnowledgeGraphs } from "./service";

beforeEach(async () => {
  await resetDb();
});

test("a rolled-back grant save durably repairs authority narrowed before the PostgreSQL commit", async () => {
  const organization = await prisma.organization.create({ data: { name: "Grant rollback repair" } });
  const [graph] = await getKnowledgeGraphs(organization.id);
  const key = await prisma.apiKey.create({
    data: {
      organizationId: organization.id,
      label: "Rollback manager",
      hashedKey: "synthetic-rollback-manager",
    },
  });
  const initial = await setApiKeyKnowledgeGraphAccess(organization.id, key.id, {
    expectedUpdatedAt: null,
    canCreate: true,
    grants: [{ graphId: graph.id, permission: "manage" }],
  });
  expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0 });
  const actor = { type: "apiKey", id: key.id } as const;
  const resource = { type: "knowledgeGraph", id: graph.id } as const;
  expect(await can(actor, "knowledgeGraph.manage", resource)).toBe(true);
  const transaction = prisma.$transaction.bind(prisma);
  const fault = vi.spyOn(prisma, "$transaction").mockImplementationOnce(async (callback, options) =>
    transaction(async (tx) => {
      await callback(tx);
      // The real transaction is still open. The public permission check must already be narrower.
      expect(await can(actor, "knowledgeGraph.manage", resource)).toBe(false);
      expect(
        await can(actor, "knowledgeGraphOrganization.create", {
          type: "knowledgeGraphOrganization",
          id: organization.id,
        })
      ).toBe(false);
      throw new Error("Injected commit failure");
    }, options)
  );
  try {
    await expect(
      setApiKeyKnowledgeGraphAccess(organization.id, key.id, {
        expectedUpdatedAt: initial.updatedAt?.toISOString() ?? null,
        canCreate: false,
        grants: [{ graphId: graph.id, permission: "read" }],
      })
    ).rejects.toThrow("Injected commit failure");
  } finally {
    fault.mockRestore();
  }
  expect(await getApiKeyKnowledgeGraphAccess(organization.id, key.id)).toMatchObject({
    canCreate: true,
    grants: [{ graphId: graph.id, permission: "manage" }],
  });
  expect(await can(actor, "knowledgeGraph.manage", resource)).toBe(false);
  // The repair event commits separately, so the failed save cannot roll it back with its own events.
  expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0 });
  expect(await can(actor, "knowledgeGraph.manage", resource)).toBe(true);
  expect(
    await can(actor, "knowledgeGraphOrganization.create", {
      type: "knowledgeGraphOrganization",
      id: organization.id,
    })
  ).toBe(true);
});

test("narrowing graph management and creation takes effect before the grant save returns", async () => {
  const organization = await prisma.organization.create({ data: { name: "Narrow graph credentials" } });
  const [graph] = await getKnowledgeGraphs(organization.id);
  const key = await prisma.apiKey.create({
    data: { organizationId: organization.id, label: "Graph manager", hashedKey: "synthetic-graph-manager" },
  });
  const actor = { type: "apiKey", id: key.id } as const;
  const resource = { type: "knowledgeGraph", id: graph.id } as const;
  expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0 });
  const initial = await setApiKeyKnowledgeGraphAccess(organization.id, key.id, {
    expectedUpdatedAt: null,
    canCreate: true,
    grants: [{ graphId: graph.id, permission: "manage" }],
  });
  expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0 });
  expect(await can(actor, "knowledgeGraph.manage", resource)).toBe(true);
  const graphOrganization = { type: "knowledgeGraphOrganization", id: organization.id } as const;
  expect(await can(actor, "knowledgeGraphOrganization.create", graphOrganization)).toBe(true);
  expect(await can(actor, "organization.manage_access", { type: "organization", id: organization.id })).toBe(
    false
  );
  const narrowed = await setApiKeyKnowledgeGraphAccess(organization.id, key.id, {
    expectedUpdatedAt: initial.updatedAt?.toISOString() ?? null,
    canCreate: false,
    grants: [{ graphId: graph.id, permission: "read" }],
  });
  expect(await can(actor, "knowledgeGraph.manage", resource)).toBe(false);
  expect(await can(actor, "knowledgeGraphOrganization.create", graphOrganization)).toBe(false);
  expect(await can(actor, "knowledgeGraph.read", resource)).toBe(true);
  await setApiKeyKnowledgeGraphAccess(organization.id, key.id, {
    expectedUpdatedAt: narrowed.updatedAt?.toISOString() ?? null,
    grants: [],
  });
  expect(await can(actor, "knowledgeGraph.read", resource)).toBe(false);
  expect(await can(actor, "knowledgeGraphOrganization.read", graphOrganization)).toBe(false);
});

test("an API key reads only explicitly named graphs independently of generic access-control grants", async () => {
  const organization = await prisma.organization.create({ data: { name: "Explicit graph credentials" } });
  const [selected] = await getKnowledgeGraphs(organization.id);
  const other = await createKnowledgeGraph(organization.id, {
    name: "Unselected context",
    document: { schemaVersion: 1, sections: [] },
    idempotencyKey: crypto.randomUUID(),
  });
  const key = await prisma.apiKey.create({
    data: {
      organizationId: organization.id,
      label: "Explicit graph reader",
      hashedKey: "synthetic-graph-reader",
      organizationAccess: { accessControl: { read: true, write: true } },
    },
  });
  expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0 });
  const actor = { type: "apiKey", id: key.id } as const;
  expect(await can(actor, "organization.manage_access", { type: "organization", id: organization.id })).toBe(
    true
  );
  expect(await can(actor, "knowledgeGraph.read", { type: "knowledgeGraph", id: selected.id })).toBe(false);
  await setApiKeyKnowledgeGraphAccess(organization.id, key.id, {
    expectedUpdatedAt: null,
    grants: [{ graphId: selected.id, permission: "read" }],
  });
  expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0 });
  expect(await can(actor, "knowledgeGraph.read", { type: "knowledgeGraph", id: selected.id })).toBe(true);
  expect(await can(actor, "knowledgeGraph.manage", { type: "knowledgeGraph", id: selected.id })).toBe(false);
  expect(await can(actor, "knowledgeGraph.read", { type: "knowledgeGraph", id: other.id })).toBe(false);
  expect(
    await can(actor, "knowledgeGraphOrganization.read", {
      type: "knowledgeGraphOrganization",
      id: organization.id,
    })
  ).toBe(true);
  expect(
    await can(actor, "knowledgeGraphOrganization.create", {
      type: "knowledgeGraphOrganization",
      id: organization.id,
    })
  ).toBe(false);
  // An identity/ownership repair owns parent links, not this credential's independently issued grant.
  await prisma.knowledgeGraph.update({
    where: { id: selected.id },
    data: { organizationId: organization.id },
  });
  expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0 });
  expect(await can(actor, "knowledgeGraph.read", { type: "knowledgeGraph", id: selected.id })).toBe(true);
  expect(
    await can(actor, "knowledgeGraphOrganization.read", {
      type: "knowledgeGraphOrganization",
      id: organization.id,
    })
  ).toBe(true);
});
