import { afterAll, beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { setApiKeyKnowledgeGraphAccess } from "@/modules/ee/knowledge-graphs/lib/credential-access";
import { createKnowledgeGraph, getKnowledgeGraphs } from "@/modules/ee/knowledge-graphs/lib/service";
import { defaultBackfillSource, runAuthzedBackfill } from "./backfill";
import type { TAuthzedBackfillApply, TAuthzedBackfillSource } from "./backfill";
import { createAuthzedBackfillApply } from "./backfill-apply";
import { getAuthzedClient } from "./client";
import { drainAuthzedOutbox } from "./outbox-processor";

beforeEach(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});
afterAll(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});

const fixture = async (permission: "read" | "manage" = "manage", canCreate = true) => {
  const organization = await prisma.organization.create({ data: { name: "Independent repair timing" } });
  await getKnowledgeGraphs(organization.id);
  const graph = await createKnowledgeGraph(organization.id, {
    name: "Named context",
    idempotencyKey: crypto.randomUUID(),
  });
  const key = await prisma.apiKey.create({
    data: { organizationId: organization.id, label: "Timing proof", hashedKey: "synthetic-rereview-key" },
  });
  const access = await setApiKeyKnowledgeGraphAccess(organization.id, key.id, {
    expectedUpdatedAt: null,
    canCreate,
    grants: [{ graphId: graph.id, permission }],
  });
  expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0 });
  return { organization, graph, key, access };
};

const checks = (apiKeyId: string, graphId: string, organizationId: string) => {
  const client = getAuthzedClient();
  const check = (objectType: string, objectId: string, permission: string) =>
    client.checkPermission({
      resource: { objectType, objectId },
      permission,
      subject: { objectType: "api_key", objectId: apiKeyId },
    });
  return {
    read: () => check("knowledge_graph", graphId, "read"),
    manage: () => check("knowledge_graph", graphId, "manage"),
    organizationRead: () => check("knowledge_graph_organization", organizationId, "read"),
    create: () => check("knowledge_graph_organization", organizationId, "create"),
  };
};

const audit = (
  organizationId: string,
  options: {
    source?: TAuthzedBackfillSource;
    apply?: TAuthzedBackfillApply;
    global?: boolean;
    prune?: boolean;
    maxPrune?: number;
  } = {}
) =>
  runAuthzedBackfill(
    {
      mode: "apply",
      prune: options.prune ?? true,
      maxPrune: options.maxPrune ?? 1,
      scope: options.global ? { kind: "all" } : { kind: "organization", organizationId },
    },
    {
      client: getAuthzedClient(),
      source: options.source,
      apply: options.apply ?? createAuthzedBackfillApply(),
    }
  );

test("exact manager and creator cleanup preserves saved graph and organization readers", async () => {
  const { organization, graph, key } = await fixture("read", false);
  const client = getAuthzedClient();
  await client.writeRelationships([
    {
      operation: "touch",
      relationship: {
        resource: { objectType: "knowledge_graph", objectId: graph.id },
        relation: "api_key_manager",
        subject: { objectType: "api_key", objectId: key.id },
      },
    },
    {
      operation: "touch",
      relationship: {
        resource: { objectType: "knowledge_graph_organization", objectId: organization.id },
        relation: "api_key_creator",
        subject: { objectType: "api_key", objectId: key.id },
      },
    },
  ]);
  const current = checks(key.id, graph.id, organization.id);
  expect(await current.manage()).toMatchObject({ allowed: true });
  expect(await current.create()).toMatchObject({ allowed: true });
  expect(await audit(organization.id)).toMatchObject({
    status: "drifted",
    counters: { orphaned: 2, pruned: 0, skipped: 1 },
  });
  expect(await current.manage()).toMatchObject({ allowed: true });
  expect(await current.create()).toMatchObject({ allowed: true });
  expect(await audit(organization.id, { maxPrune: 2 })).toMatchObject({
    status: "reconciled",
    counters: { orphaned: 2, pruned: 2 },
  });
  expect(await current.manage()).toMatchObject({ allowed: false });
  expect(await current.create()).toMatchObject({ allowed: false });
  expect(await current.read()).toMatchObject({ allowed: true });
  expect(await current.organizationRead()).toMatchObject({ allowed: true });
});

test("a grant made valid after observation survives the exact orphan repair", async () => {
  const { organization, graph, key, access } = await fixture("read", false);
  const client = getAuthzedClient();
  await client.writeRelationships([
    {
      operation: "touch",
      relationship: {
        resource: { objectType: "knowledge_graph", objectId: graph.id },
        relation: "api_key_manager",
        subject: { objectType: "api_key", objectId: key.id },
      },
    },
  ]);
  const apply = createAuthzedBackfillApply();
  let upgraded = false;
  const result = await audit(organization.id, {
    apply: {
      ...apply,
      reconcileKnowledgeGraphApiKeys: async (targets) => {
        if (!upgraded) {
          upgraded = true;
          await setApiKeyKnowledgeGraphAccess(organization.id, key.id, {
            expectedUpdatedAt: access.updatedAt?.toISOString() ?? null,
            grants: [{ graphId: graph.id, permission: "manage" }],
          });
        }
        return apply.reconcileKnowledgeGraphApiKeys(targets);
      },
    },
  });
  expect(result.status).toBe("reconciled");
  expect(upgraded).toBe(true);
  expect(await checks(key.id, graph.id, organization.id).manage()).toMatchObject({ allowed: true });
});

for (const [kind, global, prune] of [
  ["graph", false, true],
  ["graph", true, true],
  ["graph", false, false],
  ["organization", false, true],
  ["key", false, true],
] as const) {
  test(`source ${kind} disappearing after enumeration preserves withheld credential edges (${global ? "global" : "scoped"}, ${prune ? "cap" : "no prune"})`, async () => {
    const { organization, graph, key } = await fixture();
    const current = checks(key.id, graph.id, organization.id);
    expect(await current.manage()).toMatchObject({ allowed: true });
    expect(await current.create()).toMatchObject({ allowed: true });
    let deleted = false;
    const source: TAuthzedBackfillSource = {
      ...defaultBackfillSource,
      readOrganizationSource: async (organizationId) => {
        const snapshot = await defaultBackfillSource.readOrganizationSource(organizationId);
        if (organizationId === organization.id && !deleted) {
          deleted = true;
          if (kind === "graph") await prisma.knowledgeGraph.delete({ where: { id: graph.id } });
          else if (kind === "organization")
            await prisma.organization.delete({ where: { id: organization.id } });
          else await prisma.apiKey.delete({ where: { id: key.id } });
        }
        return snapshot;
      },
    };
    const result = await audit(organization.id, { source, global, prune });
    expect(deleted).toBe(true);
    const observed = {
      status: result.status,
      pruned: result.counters.pruned,
      manage: (await current.manage()).allowed,
      create: (await current.create()).allowed,
    };
    expect(observed).toMatchObject({ status: "drifted", pruned: 0, manage: true, create: true });
  });
}
