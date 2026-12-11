import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import {
  archiveKnowledgeGraph,
  getKnowledgeGraphArchiveImpact,
} from "@/modules/ee/knowledge-graphs/lib/archive";
import { setMcpKnowledgeGraphAccess } from "@/modules/ee/knowledge-graphs/lib/credential-access";
import { createKnowledgeGraph, getKnowledgeGraphs } from "@/modules/ee/knowledge-graphs/lib/service";
import { runAuthzedBackfill } from "./backfill";
import { createAuthzedBackfillApply, createAuthzedBackfillNoopApply } from "./backfill-apply";
import { getAuthzedClient } from "./client";
import { drainAuthzedOutbox } from "./outbox-processor";

beforeEach(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});

const fixture = async () => {
  const user = await prisma.user.create({
    data: { name: "Graph issuer", email: "repair-issuer@example.com" },
  });
  const client = await prisma.oauthClient.create({ data: { clientId: "repair-client", redirectUris: [] } });
  const grant = await prisma.mcpGrant.create({ data: { userId: user.id, clientId: client.clientId } });
  const a = await prisma.organization.create({ data: { name: "Scoped graph source" } });
  const b = await prisma.organization.create({ data: { name: "Unrelated graph source" } });
  await getKnowledgeGraphs(a.id);
  const ga = await createKnowledgeGraph(a.id, {
    name: "Selected non-default context",
    idempotencyKey: crypto.randomUUID(),
  });
  const [gb] = await getKnowledgeGraphs(b.id);
  await setMcpKnowledgeGraphAccess(a.id, user.id, grant.id, {
    expectedUpdatedAt: null,
    grants: [{ graphId: ga.id, permission: "read" }],
  });
  await setMcpKnowledgeGraphAccess(b.id, user.id, grant.id, {
    expectedUpdatedAt: null,
    grants: [{ graphId: gb.id, permission: "manage" }],
  });
  expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0 });
  return { user, grant, a, b, ga, gb };
};

const relation = (grantId: string, objectType: string, objectId: string, name: string) => ({
  resource: { objectType, objectId },
  relation: name,
  subject: { objectType: "mcp_grant", objectId: grantId },
});
const reaches = async (grantId: string, objectType: string, objectId: string, permission: string) =>
  (
    await getAuthzedClient().checkPermission({
      resource: { objectType, objectId },
      permission,
      subject: { objectType: "mcp_grant", objectId: grantId },
    })
  ).allowed;
const audit = (organizationId: string, maxPrune = 500, global = false, prune = true, dry = false) =>
  runAuthzedBackfill(
    {
      mode: dry ? "dry_run" : "apply",
      prune,
      maxPrune,
      scope: global ? { kind: "all" } : { kind: "organization", organizationId },
    },
    {
      client: getAuthzedClient(),
      apply: dry ? createAuthzedBackfillNoopApply() : createAuthzedBackfillApply(),
    }
  );

test("a scoped audit restores missing named source reach without widening the connection's other organizations", async () => {
  const f = await fixture();
  const saved = await prisma.mcpKnowledgeGraphAccess.findUniqueOrThrow({
    where: { grantId_organizationId: { grantId: f.grant.id, organizationId: f.a.id } },
  });
  await setMcpKnowledgeGraphAccess(f.a.id, f.user.id, f.grant.id, {
    expectedUpdatedAt: saved.updatedAt.toISOString(),
    grants: [{ graphId: f.ga.id, permission: "manage" }],
  });
  await drainAuthzedOutbox();
  for (const graph of [f.ga, f.gb])
    await getAuthzedClient().writeRelationships([
      { operation: "delete", relationship: relation(f.grant.id, "knowledge_graph", graph.id, "mcp_manager") },
    ]);
  await prisma.authzedProjectionOutbox.deleteMany();
  expect(await audit(f.a.id, 500, false, false, true)).toMatchObject({
    status: "drifted",
    counters: { missing: 1, failed: 0 },
  });
  expect(await audit(f.a.id)).toMatchObject({ status: "reconciled", counters: { failed: 0, pruned: 0 } });
  expect(await reaches(f.grant.id, "knowledge_graph", f.ga.id, "mcp_manage")).toBe(true);
  expect(await reaches(f.grant.id, "knowledge_graph", f.gb.id, "mcp_manage")).toBe(false);
  expect(await reaches(f.grant.id, "knowledge_graph", f.gb.id, "mcp_read")).toBe(true);
});

for (const global of [false, true])
  for (const prune of [false, true]) {
    test(`OAuth source restoration respects ${global ? "global" : "organization"} ${prune ? "over-budget" : "no-prune"} orphan decisions`, async () => {
      const f = await fixture();
      await getAuthzedClient().writeRelationships([
        { operation: "touch", relationship: relation(f.grant.id, "knowledge_graph", f.ga.id, "mcp_manager") },
        {
          operation: "touch",
          relationship: relation(f.grant.id, "knowledge_graph_organization", f.a.id, "mcp_creator"),
        },
      ]);
      await prisma.authzedProjectionOutbox.deleteMany();
      expect(await audit(f.a.id, 1, global, prune)).toMatchObject({
        status: "drifted",
        counters: { orphaned: 2, pruned: 0, failed: 0 },
      });
      expect(await reaches(f.grant.id, "knowledge_graph", f.ga.id, "mcp_manage")).toBe(true);
      expect(await reaches(f.grant.id, "knowledge_graph_organization", f.a.id, "mcp_create")).toBe(true);
      expect(await reaches(f.grant.id, "knowledge_graph", f.gb.id, "mcp_manage")).toBe(true);
    });
  }

test("approved exact OAuth cleanup removes stale management and creation while preserving readers and other organizations", async () => {
  const f = await fixture();
  await getAuthzedClient().writeRelationships([
    { operation: "touch", relationship: relation(f.grant.id, "knowledge_graph", f.ga.id, "mcp_manager") },
    {
      operation: "touch",
      relationship: relation(f.grant.id, "knowledge_graph_organization", f.a.id, "mcp_creator"),
    },
  ]);
  await prisma.authzedProjectionOutbox.deleteMany();
  expect(await audit(f.a.id, 2)).toMatchObject({
    status: "reconciled",
    counters: { orphaned: 2, pruned: 2, failed: 0 },
  });
  expect(await reaches(f.grant.id, "knowledge_graph", f.ga.id, "mcp_manage")).toBe(false);
  expect(await reaches(f.grant.id, "knowledge_graph", f.ga.id, "mcp_read")).toBe(true);
  expect(await reaches(f.grant.id, "knowledge_graph_organization", f.a.id, "mcp_create")).toBe(false);
  expect(await reaches(f.grant.id, "knowledge_graph_organization", f.a.id, "mcp_read")).toBe(true);
  expect(await reaches(f.grant.id, "knowledge_graph", f.gb.id, "mcp_manage")).toBe(true);
});

test("a receiving graph audit finds foreign connection grants without rewriting that connection's valid source", async () => {
  const f = await fixture();
  await prisma.mcpKnowledgeGraphAccess.delete({
    where: { grantId_organizationId: { grantId: f.grant.id, organizationId: f.a.id } },
  });
  await drainAuthzedOutbox();
  await getAuthzedClient().writeRelationships([
    { operation: "touch", relationship: relation(f.grant.id, "knowledge_graph", f.ga.id, "mcp_reader") },
  ]);
  await prisma.authzedProjectionOutbox.deleteMany();
  expect(await audit(f.a.id)).toMatchObject({
    status: "reconciled",
    counters: { orphaned: 1, pruned: 1, failed: 0 },
  });
  expect(await reaches(f.grant.id, "knowledge_graph", f.ga.id, "mcp_read")).toBe(false);
  expect(await reaches(f.grant.id, "knowledge_graph", f.gb.id, "mcp_manage")).toBe(true);
});

test("OAuth source query failure cannot turn valid relationships into orphan deletions", async () => {
  const f = await fixture();
  const fault = vi
    .spyOn(prisma.mcpKnowledgeGraphGrant, "findMany")
    .mockRejectedValueOnce(new Error("Synthetic OAuth source failure"));
  try {
    expect(await audit(f.a.id)).toMatchObject({ status: "failed", counters: { failed: 1, pruned: 0 } });
  } finally {
    fault.mockRestore();
  }
  expect(await reaches(f.grant.id, "knowledge_graph", f.ga.id, "mcp_read")).toBe(true);
  expect(await reaches(f.grant.id, "knowledge_graph", f.gb.id, "mcp_manage")).toBe(true);
});

test("a connection deleted without a surviving outbox event is cleaned by the full source audit", async () => {
  const f = await fixture();
  await prisma.mcpGrant.delete({ where: { id: f.grant.id } });
  await prisma.authzedProjectionOutbox.deleteMany();
  expect(await audit(f.a.id, 500, true)).toMatchObject({
    status: "reconciled",
    counters: { orphaned: 5, pruned: 5, failed: 0 },
  });
  expect(await reaches(f.grant.id, "knowledge_graph", f.ga.id, "mcp_read")).toBe(false);
  expect(await reaches(f.grant.id, "knowledge_graph", f.gb.id, "mcp_manage")).toBe(false);
  expect(await prisma.knowledgeGraph.count()).toBe(3);
});

test("a scoped connection repair preserves withheld rights on an unrelated third organization", async () => {
  const f = await fixture();
  const third = await prisma.organization.create({ data: { name: "Outside repair scope" } });
  const [gc] = await getKnowledgeGraphs(third.id);
  await drainAuthzedOutbox();
  await getAuthzedClient().writeRelationships([
    { operation: "touch", relationship: relation(f.grant.id, "knowledge_graph", f.ga.id, "mcp_manager") },
    { operation: "touch", relationship: relation(f.grant.id, "knowledge_graph", gc.id, "mcp_manager") },
    {
      operation: "touch",
      relationship: relation(f.grant.id, "knowledge_graph_organization", third.id, "mcp_creator"),
    },
  ]);
  await prisma.authzedProjectionOutbox.deleteMany();
  expect(await audit(f.a.id)).toMatchObject({
    status: "reconciled",
    counters: { orphaned: 1, pruned: 1, failed: 0 },
  });
  expect(await reaches(f.grant.id, "knowledge_graph", f.ga.id, "mcp_manage")).toBe(false);
  expect(await reaches(f.grant.id, "knowledge_graph", gc.id, "mcp_manage")).toBe(true);
  expect(await reaches(f.grant.id, "knowledge_graph_organization", third.id, "mcp_create")).toBe(true);
});

test("OAuth grant permission made valid after observation survives exact orphan repair", async () => {
  const f = await fixture();
  await getAuthzedClient().writeRelationships([
    { operation: "touch", relationship: relation(f.grant.id, "knowledge_graph", f.ga.id, "mcp_manager") },
  ]);
  const apply = createAuthzedBackfillApply();
  let upgraded = false;
  const result = await runAuthzedBackfill(
    { mode: "apply", prune: true, maxPrune: 500, scope: { kind: "organization", organizationId: f.a.id } },
    {
      client: getAuthzedClient(),
      apply: {
        ...apply,
        reconcileKnowledgeGraphMcpGrants: async (targets) => {
          if (!upgraded && targets.pruneRefs?.length) {
            upgraded = true;
            const current = await prisma.mcpKnowledgeGraphAccess.findUniqueOrThrow({
              where: { grantId_organizationId: { grantId: f.grant.id, organizationId: f.a.id } },
            });
            await setMcpKnowledgeGraphAccess(f.a.id, f.user.id, f.grant.id, {
              expectedUpdatedAt: current.updatedAt.toISOString(),
              grants: [{ graphId: f.ga.id, permission: "manage" }],
            });
          }
          const repaired = await apply.reconcileKnowledgeGraphMcpGrants(targets);
          if (targets.pruneRefs?.length)
            expect(await reaches(f.grant.id, "knowledge_graph", f.ga.id, "mcp_manage")).toBe(true);
          return repaired;
        },
      },
    }
  );
  expect(upgraded).toBe(true);
  expect(await reaches(f.grant.id, "knowledge_graph", f.ga.id, "mcp_manage")).toBe(true);
  expect(result.status).toBe("reconciled");
  expect(await reaches(f.grant.id, "knowledge_graph", f.gb.id, "mcp_manage")).toBe(true);
});

test("archived OAuth graph selections converge without inventing a missing archived identity", async () => {
  const f = await fixture();
  const impact = await getKnowledgeGraphArchiveImpact(f.a.id, f.ga.id);
  await archiveKnowledgeGraph(f.a.id, f.ga.id, { expectedImpactHash: impact.hash });
  await drainAuthzedOutbox();
  expect(await audit(f.a.id)).toMatchObject({ status: "reconciled", counters: { missing: 0, failed: 0 } });
  expect(await reaches(f.grant.id, "knowledge_graph", f.ga.id, "mcp_read")).toBe(false);
  expect(await reaches(f.grant.id, "knowledge_graph_organization", f.a.id, "mcp_read")).toBe(false);
  expect(await reaches(f.grant.id, "knowledge_graph", f.gb.id, "mcp_manage")).toBe(true);
});

for (const [kind, global, prune] of [
  ["graph", false, true],
  ["graph", true, true],
  ["graph", false, false],
  ["organization", false, true],
  ["connection", false, true],
] as const) {
  test(`late ${kind} deletion cannot bypass OAuth ${global ? "global" : "organization"} ${prune ? "prune budget" : "no-prune"} scope`, async () => {
    const f = await fixture();
    const apply = createAuthzedBackfillApply();
    let deleted = false;
    const result = await runAuthzedBackfill(
      {
        mode: "apply",
        prune,
        maxPrune: 1,
        scope: global ? { kind: "all" } : { kind: "organization", organizationId: f.a.id },
      },
      {
        client: getAuthzedClient(),
        apply: {
          ...apply,
          reconcileKnowledgeGraphMcpGrants: async (targets) => {
            if (
              !deleted &&
              targets.sourceOrganizationId === f.a.id &&
              targets.grantIds?.includes(f.grant.id)
            ) {
              deleted = true;
              if (kind === "graph") await prisma.knowledgeGraph.delete({ where: { id: f.ga.id } });
              else if (kind === "organization") await prisma.organization.delete({ where: { id: f.a.id } });
              else await prisma.mcpGrant.delete({ where: { id: f.grant.id } });
            }
            return apply.reconcileKnowledgeGraphMcpGrants(targets);
          },
        },
      }
    );
    expect(deleted).toBe(true);
    expect(result.counters.failed).toBe(0);
    expect(result.counters.pruned).toBe(0);
    expect(await reaches(f.grant.id, "knowledge_graph", f.ga.id, "mcp_read")).toBe(true);
    expect(await reaches(f.grant.id, "knowledge_graph", f.gb.id, "mcp_manage")).toBe(true);
  });
}

// Every retained fixture stays below the operator prune cap, including the 251-grant historical case.
afterAll(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});
