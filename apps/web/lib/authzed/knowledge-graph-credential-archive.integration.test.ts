import { beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { can } from "@/lib/authorization";
import {
  archiveKnowledgeGraph,
  getKnowledgeGraphArchiveImpact,
} from "@/modules/ee/knowledge-graphs/lib/archive";
import { setApiKeyKnowledgeGraphAccess } from "@/modules/ee/knowledge-graphs/lib/credential-access";
import { createKnowledgeGraph, getKnowledgeGraphs } from "@/modules/ee/knowledge-graphs/lib/service";

beforeEach(async () => {
  await resetDb();
});

test("archived graphs and their named grants converge without making an archived identity appear missing", async () => {
  const organization = await prisma.organization.create({ data: { name: "Archived credential source" } });
  await getKnowledgeGraphs(organization.id);
  const graph = await createKnowledgeGraph(organization.id, {
    name: "Retired context",
    idempotencyKey: crypto.randomUUID(),
  });
  const key = await prisma.apiKey.create({
    data: { organizationId: organization.id, label: "Retired reader", hashedKey: "synthetic-archived-key" },
  });
  await setApiKeyKnowledgeGraphAccess(organization.id, key.id, {
    expectedUpdatedAt: null,
    grants: [{ graphId: graph.id, permission: "read" }],
  });
  await synchronizeAuthzedIntegrationFixture();
  const actor = { type: "apiKey", id: key.id } as const;
  const resource = { type: "knowledgeGraph", id: graph.id } as const;
  expect(await can(actor, "knowledgeGraph.read", resource)).toBe(true);
  const impact = await getKnowledgeGraphArchiveImpact(organization.id, graph.id);
  await archiveKnowledgeGraph(organization.id, graph.id, { expectedImpactHash: impact.hash });
  expect(await can(actor, "knowledgeGraph.read", resource)).toBe(false);
  await synchronizeAuthzedIntegrationFixture();
  expect(await can(actor, "knowledgeGraph.read", resource)).toBe(false);
  expect(
    await can(actor, "knowledgeGraphOrganization.read", {
      type: "knowledgeGraphOrganization",
      id: organization.id,
    })
  ).toBe(false);
});
