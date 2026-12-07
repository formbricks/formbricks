import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import {
  archiveKnowledgeGraph,
  getKnowledgeGraphArchiveImpact,
} from "@/modules/ee/knowledge-graphs/lib/archive";
import { setApiKeyKnowledgeGraphAccess } from "@/modules/ee/knowledge-graphs/lib/credential-access";
import { createKnowledgeGraph, getKnowledgeGraphs } from "@/modules/ee/knowledge-graphs/lib/service";
import { runAuthzedBackfill } from "./backfill";
import { createAuthzedBackfillApply } from "./backfill-apply";
import { getAuthzedClient } from "./client";
import { readKnowledgeGraphApiKeySource } from "./knowledge-graph-api-key-source";
import { drainAuthzedOutbox } from "./outbox-processor";

beforeEach(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});
afterAll(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});

const audit = (organizationId: string, maxPrune = 500, global = false, prune = true) =>
  runAuthzedBackfill(
    {
      mode: "apply",
      prune,
      maxPrune,
      scope: global ? { kind: "all" } : { kind: "organization", organizationId },
    },
    { client: getAuthzedClient(), apply: createAuthzedBackfillApply() }
  );

test("source refuses 10001 active historical selections rather than silently truncating", async () => {
  const organization = await prisma.organization.create({ data: { name: "Actual credential overflow" } });
  const key = await prisma.apiKey.create({
    data: { organizationId: organization.id, label: "Overflow", hashedKey: "synthetic-spec-cap" },
  });
  await prisma.apiKeyKnowledgeGraphAccess.create({
    data: { apiKeyId: key.id, organizationId: organization.id },
  });
  const graphIds = Array.from({ length: 10001 }, (_, index) => `cap_graph_${String(index).padStart(5, "0")}`);
  await prisma.knowledgeGraph.createMany({
    data: graphIds.map((id) => ({ id, organizationId: organization.id, name: id })),
  });
  await prisma.apiKeyKnowledgeGraphGrant.createMany({
    data: graphIds.map((graphId) => ({
      apiKeyId: key.id,
      organizationId: organization.id,
      graphId,
      permission: "read",
    })),
  });
  await expect(readKnowledgeGraphApiKeySource(key.id)).rejects.toMatchObject({
    code: "authzed_projection_invalid_source",
  });
});

test("a credential source query error fails the unit and preserves valid authority", async () => {
  const organization = await prisma.organization.create({ data: { name: "Actual credential source error" } });
  const [graph] = await getKnowledgeGraphs(organization.id);
  const key = await prisma.apiKey.create({
    data: {
      organizationId: organization.id,
      label: "Source error",
      hashedKey: "synthetic-spec-source-error",
    },
  });
  await setApiKeyKnowledgeGraphAccess(organization.id, key.id, {
    expectedUpdatedAt: null,
    grants: [{ graphId: graph.id, permission: "manage" }],
  });
  expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0 });
  const read = vi
    .spyOn(prisma.apiKeyKnowledgeGraphGrant, "findMany")
    .mockRejectedValueOnce(new Error("Synthetic source read failure"));
  try {
    expect(await audit(organization.id)).toMatchObject({
      status: "failed",
      truncated: true,
      counters: { failed: 1, pruned: 0 },
    });
  } finally {
    read.mockRestore();
  }
  expect(
    await getAuthzedClient().checkPermission({
      resource: { objectType: "knowledge_graph", objectId: graph.id },
      permission: "manage",
      subject: { objectType: "api_key", objectId: key.id },
    })
  ).toMatchObject({ allowed: true });
});

for (const [ownKey, global] of [
  [false, false],
  [true, false],
  [true, true],
] as const) {
  test(`a two-edge orphan over the scoped prune cap changes no authority (${global ? "global" : ownKey ? "same" : "foreign"} organization key)`, async () => {
    const organization = await prisma.organization.create({ data: { name: "Prune receiving graph" } });
    const source = ownKey
      ? organization
      : await prisma.organization.create({ data: { name: "Prune credential source" } });
    const [selected] = await getKnowledgeGraphs(source.id);
    const receiving = await createKnowledgeGraph(organization.id, {
      name: "Orphan receiving context",
      idempotencyKey: crypto.randomUUID(),
    });
    const key = await prisma.apiKey.create({
      data: { organizationId: source.id, label: "Prune proof", hashedKey: `synthetic-spec-prune-${ownKey}` },
    });
    await setApiKeyKnowledgeGraphAccess(source.id, key.id, {
      expectedUpdatedAt: null,
      grants: [{ graphId: selected.id, permission: "read" }],
    });
    expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0 });
    const client = getAuthzedClient();
    await client.writeRelationships(
      ["api_key_reader", "api_key_manager"].map((relation) => ({
        operation: "touch" as const,
        relationship: {
          resource: { objectType: "knowledge_graph", objectId: receiving.id },
          relation,
          subject: { objectType: "api_key", objectId: key.id },
        },
      }))
    );
    expect(
      await client.checkPermission({
        resource: { objectType: "knowledge_graph", objectId: receiving.id },
        permission: "manage",
        subject: { objectType: "api_key", objectId: key.id },
      })
    ).toMatchObject({ allowed: true });
    expect(await audit(organization.id, 500, global, false)).toMatchObject({
      status: "drifted",
      counters: { orphaned: 2, pruned: 0 },
    });
    expect(await audit(organization.id, 1, global)).toMatchObject({
      status: "drifted",
      counters: { orphaned: 2, pruned: 0, skipped: 1 },
    });
    expect(
      await client.checkPermission({
        resource: { objectType: "knowledge_graph", objectId: receiving.id },
        permission: "manage",
        subject: { objectType: "api_key", objectId: key.id },
      })
    ).toMatchObject({ allowed: true });
    expect(await audit(organization.id, 2, global)).toMatchObject({ status: "reconciled" });
    expect(
      await client.checkPermission({
        resource: { objectType: "knowledge_graph", objectId: receiving.id },
        permission: "manage",
        subject: { objectType: "api_key", objectId: key.id },
      })
    ).toMatchObject({ allowed: false });
  });
}

test("a scoped prune removes only its approved relation and preserves an orphan in another organization", async () => {
  const organizations = await Promise.all(
    ["Issuer", "Receiving", "Unobserved"].map((name) => prisma.organization.create({ data: { name } }))
  );
  const graphs = await Promise.all(
    organizations.map(async (organization) => (await getKnowledgeGraphs(organization.id))[0])
  );
  const key = await prisma.apiKey.create({
    data: {
      organizationId: organizations[0].id,
      label: "Scoped cleanup",
      hashedKey: "synthetic-scoped-cleanup",
    },
  });
  await setApiKeyKnowledgeGraphAccess(organizations[0].id, key.id, {
    expectedUpdatedAt: null,
    grants: [{ graphId: graphs[0].id, permission: "read" }],
  });
  expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0 });
  const client = getAuthzedClient();
  await client.writeRelationships(
    graphs.slice(1).map((graph) => ({
      operation: "touch" as const,
      relationship: {
        resource: { objectType: "knowledge_graph", objectId: graph.id },
        relation: "api_key_reader",
        subject: { objectType: "api_key", objectId: key.id },
      },
    }))
  );
  const reads = (graphId: string) =>
    client.checkPermission({
      resource: { objectType: "knowledge_graph", objectId: graphId },
      permission: "read",
      subject: { objectType: "api_key", objectId: key.id },
    });
  expect(await reads(graphs[1].id)).toMatchObject({ allowed: true });
  expect(await reads(graphs[2].id)).toMatchObject({ allowed: true });
  expect(await audit(organizations[1].id, 1)).toMatchObject({
    status: "reconciled",
    counters: { pruned: 1 },
  });
  expect(await reads(graphs[1].id)).toMatchObject({ allowed: false });
  expect(await reads(graphs[2].id)).toMatchObject({ allowed: true });
  expect(await audit(organizations[2].id, 1)).toMatchObject({
    status: "reconciled",
    counters: { pruned: 1 },
  });
  expect(await reads(graphs[2].id)).toMatchObject({ allowed: false });
});

test("retired identity repair cannot bypass the credential cleanup budget", async () => {
  const organization = await prisma.organization.create({ data: { name: "Retired graph prune budget" } });
  await getKnowledgeGraphs(organization.id);
  const graph = await createKnowledgeGraph(organization.id, {
    name: "Retired grants",
    idempotencyKey: crypto.randomUUID(),
  });
  const key = await prisma.apiKey.create({
    data: {
      organizationId: organization.id,
      label: "Retired grant budget",
      hashedKey: "synthetic-retired-budget",
    },
  });
  await setApiKeyKnowledgeGraphAccess(organization.id, key.id, {
    expectedUpdatedAt: null,
    grants: [{ graphId: graph.id, permission: "manage" }],
  });
  expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0 });
  const client = getAuthzedClient();
  const management = () =>
    client.checkPermission({
      resource: { objectType: "knowledge_graph", objectId: graph.id },
      permission: "manage",
      subject: { objectType: "api_key", objectId: key.id },
    });
  expect(await management()).toMatchObject({ allowed: true });
  const impact = await getKnowledgeGraphArchiveImpact(organization.id, graph.id);
  await archiveKnowledgeGraph(organization.id, graph.id, { expectedImpactHash: impact.hash });
  // No event delivery: this is the operator's source repair, with its own cleanup budget.
  expect(await audit(organization.id, 2)).toMatchObject({
    status: "drifted",
    counters: { orphaned: 3, pruned: 0, skipped: 1 },
  });
  expect(await management()).toMatchObject({ allowed: true });
  expect(await audit(organization.id, 3)).toMatchObject({
    status: "reconciled",
    counters: { orphaned: 3, pruned: 3 },
  });
  expect(await management()).toMatchObject({ allowed: false });
});
