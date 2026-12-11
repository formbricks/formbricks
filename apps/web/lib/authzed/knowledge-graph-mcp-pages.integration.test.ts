import { beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { visitKnowledgeGraphMcpGrantPages } from "./backfill-graph-mcp";
import { AUTHZED_TARGET_CHUNK_SIZE } from "./constants";
import { readKnowledgeGraphMcpGrantIdPage } from "./knowledge-graph-mcp-source";

beforeEach(resetDb);

test("organization source enumeration pages past 200 connections and holds its initial upper bound", async () => {
  const user = await prisma.user.create({ data: { name: "Issuer", email: "page-issuer@example.com" } });
  const [organization, foreign] = await Promise.all([
    prisma.organization.create({ data: { name: "Paged source" } }),
    prisma.organization.create({ data: { name: "Foreign source" } }),
  ]);
  const ids = Array.from(
    { length: AUTHZED_TARGET_CHUNK_SIZE * 2 + 5 },
    (_, i) => `m${String(i).padStart(23, "0")}`
  );
  const laterId = `z${"0".repeat(23)}`;
  const foreignId = `x${"0".repeat(23)}`;
  await prisma.oauthClient.createMany({
    data: [...ids, laterId, foreignId].map((clientId) => ({ clientId, redirectUris: [] })),
  });
  await prisma.mcpGrant.createMany({
    data: [...ids, laterId, foreignId].map((id) => ({ id, clientId: id, userId: user.id })),
  });
  await prisma.mcpKnowledgeGraphAccess.createMany({
    data: ids.map((grantId) => ({ grantId, organizationId: organization.id, canCreate: true })),
  });
  await prisma.mcpKnowledgeGraphAccess.create({
    data: { grantId: foreignId, organizationId: foreign.id, canCreate: true },
  });
  const first = await readKnowledgeGraphMcpGrantIdPage(organization.id);
  expect(first.ids).toHaveLength(AUTHZED_TARGET_CHUNK_SIZE);
  expect(first.throughId).toBe(ids[ids.length - 1]);
  await prisma.mcpKnowledgeGraphAccess.create({
    data: { grantId: laterId, organizationId: organization.id, canCreate: true },
  });
  const second = await readKnowledgeGraphMcpGrantIdPage(
    organization.id,
    first.ids[first.ids.length - 1],
    first.throughId!
  );
  const third = await readKnowledgeGraphMcpGrantIdPage(
    organization.id,
    second.ids[second.ids.length - 1],
    first.throughId!
  );
  expect([...first.ids, ...second.ids, ...third.ids]).toEqual(ids);
  expect(third.ids).toHaveLength(5);
  const seen: string[] = [];
  await visitKnowledgeGraphMcpGrantPages(organization.id, readKnowledgeGraphMcpGrantIdPage, async (page) => {
    seen.push(...page);
    return true;
  });
  expect(seen).toEqual([...ids, laterId]);
});

test("connections arriving after an applying source pass begins wait for the next pass", async () => {
  const user = await prisma.user.create({ data: { name: "Issuer", email: "cutoff-issuer@example.com" } });
  const organization = await prisma.organization.create({ data: { name: "Fixed source cutoff" } });
  const ids = Array.from(
    { length: AUTHZED_TARGET_CHUNK_SIZE + 5 },
    (_, i) => `m${String(i).padStart(23, "0")}`
  );
  const laterId = `z${"0".repeat(23)}`;
  await prisma.oauthClient.createMany({
    data: [...ids, laterId].map((clientId) => ({ clientId, redirectUris: [] })),
  });
  await prisma.mcpGrant.createMany({
    data: [...ids, laterId].map((id) => ({ id, clientId: id, userId: user.id })),
  });
  await prisma.mcpKnowledgeGraphAccess.createMany({
    data: ids.map((grantId) => ({ grantId, organizationId: organization.id, canCreate: true })),
  });
  const seen: string[] = [];
  await visitKnowledgeGraphMcpGrantPages(organization.id, readKnowledgeGraphMcpGrantIdPage, async (page) => {
    seen.push(...page);
    if (seen.length === AUTHZED_TARGET_CHUNK_SIZE) {
      await prisma.mcpKnowledgeGraphAccess.create({
        data: { grantId: laterId, organizationId: organization.id, canCreate: true },
      });
    }
    return true;
  });
  expect(seen).toEqual(ids);
  expect(
    await prisma.authzedProjectionOutbox.count({
      where: { targetType: "knowledge_graph_mcp", primaryId: laterId },
    })
  ).toBeGreaterThan(0);
});
