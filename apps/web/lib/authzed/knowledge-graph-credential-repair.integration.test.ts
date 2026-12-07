import { beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { can } from "@/lib/authorization";
import { setApiKeyKnowledgeGraphAccess } from "@/modules/ee/knowledge-graphs/lib/credential-access";
import { getKnowledgeGraphs } from "@/modules/ee/knowledge-graphs/lib/service";
import { runAuthzedBackfill } from "./backfill";
import { createAuthzedBackfillApply, createAuthzedBackfillNoopApply } from "./backfill-apply";
import { getAuthzedClient } from "./client";
import { drainAuthzedOutbox } from "./outbox-processor";
import { readAllRelationships } from "./relationship-reads";

beforeEach(async () => {
  await resetDb();
});

test("source audits preserve named grants, repair missing rights and remove foreign and deleted credential edges", async () => {
  const organization = await prisma.organization.create({ data: { name: "Credential source repair" } });
  const foreign = await prisma.organization.create({ data: { name: "Foreign graph" } });
  const [graph] = await getKnowledgeGraphs(organization.id);
  const [other] = await getKnowledgeGraphs(foreign.id);
  const key = await prisma.apiKey.create({
    data: { organizationId: organization.id, label: "Repair", hashedKey: "synthetic-graph-repair" },
  });
  await setApiKeyKnowledgeGraphAccess(organization.id, key.id, {
    expectedUpdatedAt: null,
    canCreate: true,
    grants: [{ graphId: graph.id, permission: "manage" }],
  });
  expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0 });
  const client = getAuthzedClient();
  const audit = (mode: "apply" | "dry_run", organizationId?: string) =>
    runAuthzedBackfill(
      {
        mode,
        prune: true,
        maxPrune: 500,
        scope: organizationId ? { kind: "organization", organizationId } : { kind: "all" },
      },
      { client, apply: mode === "apply" ? createAuthzedBackfillApply() : createAuthzedBackfillNoopApply() }
    );
  expect(await audit("dry_run", organization.id)).toMatchObject({ status: "reconciled" });
  const actor = { type: "apiKey", id: key.id } as const;
  const resource = { type: "knowledgeGraph", id: graph.id } as const;
  expect(await can(actor, "knowledgeGraph.manage", resource)).toBe(true);
  await client.deleteRelationships({
    resourceType: "knowledge_graph",
    resourceId: graph.id,
    relation: "api_key_manager",
    subject: { objectType: "api_key", objectId: key.id },
  });
  expect(await audit("dry_run", organization.id)).toMatchObject({ status: "drifted" });
  expect(await can(actor, "knowledgeGraph.manage", resource)).toBe(false);
  expect(await audit("apply", organization.id)).toMatchObject({ status: "reconciled" });
  expect(await can(actor, "knowledgeGraph.manage", resource)).toBe(true);

  await client.writeRelationships([
    {
      operation: "touch",
      relationship: {
        resource: { objectType: "knowledge_graph", objectId: other.id },
        relation: "api_key_reader",
        subject: { objectType: "api_key", objectId: key.id },
      },
    },
  ]);
  const foreignResource = { type: "knowledgeGraph", id: other.id } as const;
  expect(
    await client.checkPermission({
      resource: { objectType: "knowledge_graph", objectId: other.id },
      permission: "read",
      subject: { objectType: "api_key", objectId: key.id },
    })
  ).toMatchObject({ allowed: true });
  expect(await can(actor, "knowledgeGraph.read", foreignResource)).toBe(false);
  // Repair the receiving organization, even though the credential belongs to a different one.
  expect(await audit("dry_run", foreign.id)).toMatchObject({ status: "drifted" });
  expect(await audit("apply", foreign.id)).toMatchObject({ status: "reconciled" });
  expect(await can(actor, "knowledgeGraph.read", foreignResource)).toBe(false);
  expect(await can(actor, "knowledgeGraph.manage", resource)).toBe(true);

  await prisma.apiKey.delete({ where: { id: key.id } });
  // Deliberately discard delivery events: the full source sweep must still find dangling subjects.
  await prisma.$executeRaw`DELETE FROM "AuthzedProjectionOutbox"`;
  expect(await audit("apply")).toMatchObject({ status: "reconciled" });
  for (const resourceType of ["knowledge_graph", "knowledge_graph_organization"]) {
    expect(
      (
        await readAllRelationships(client, {
          resourceType,
          subject: { objectType: "api_key", objectId: key.id },
        })
      ).relationships
    ).toEqual([]);
  }
});
