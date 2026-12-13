import { NextRequest } from "next/server";
import { expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { setHeadersInFlight } from "@/integration/next-headers";
import { createUser, signIn } from "@/integration/oauth-flow";
import { fixture } from "@/integration/topic-fixture";
import {
  createKnowledgeGraph,
  getKnowledgeGraphs,
  updateKnowledgeGraph,
} from "@/modules/ee/knowledge-graphs/lib/service";
import { KNOWLEDGE_GRAPH_WORKSPACE_PICKER_LIMIT } from "@/modules/ee/knowledge-graphs/lib/workspace-assignments";

vi.mock("@/lib/constants", async (original) => ({
  ...(await original<typeof import("@/lib/constants")>()),
  IS_FORMBRICKS_CLOUD: true,
}));
vi.mock("@/modules/entitlements/lib/provider", async () => ({
  getOrganizationEntitlementsContext: (await import("@/integration/topic-fixture")).topicEntitlements,
}));
vi.mock("@/modules/ee/license-check/lib/license", async () => ({
  getEnterpriseLicense: (await import("@/integration/topic-fixture")).topicEnterpriseLicense,
}));
vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);
vi.mock("next/server", async (original) =>
  (await import("@/integration/after")).withAfterMock(await original())
);

test("the session POST refuses foreign graphs and stale defaults, and returns its transaction's editing token", async () => {
  await createUser("graph-default@example.com", "Correct-Horse1", "Graph owner");
  const { cookie, userId } = await signIn("graph-default@example.com", "Correct-Horse1");
  const f = await fixture();
  await prisma.membership.create({
    data: { organizationId: f.organization.id, userId, role: "owner", accepted: true },
  });
  const [previous] = await getKnowledgeGraphs(f.organization.id);
  const target = await createKnowledgeGraph(f.organization.id, {
    name: "Next default",
    idempotencyKey: crypto.randomUUID(),
  });
  const foreign = await prisma.organization.create({ data: { name: "Foreign graph owner" } });
  const [foreignGraph] = await getKnowledgeGraphs(foreign.id);
  await synchronizeAuthzedIntegrationFixture();
  const { POST } = await import("./route");
  const send = (id: string, body: unknown, query = "") => {
    const request = new NextRequest(
      `http://localhost:3000/api/internal/knowledge-graphs/${id}/default${query}`,
      {
        method: "POST",
        headers: { cookie, ...SAME_ORIGIN_HEADERS, "content-type": "application/json" },
        body: JSON.stringify(body),
      }
    );
    setHeadersInFlight(request.headers);
    return POST(request, { params: Promise.resolve({ knowledgeGraphId: id }) });
  };
  expect(
    (await send(foreignGraph.id, { expectedUpdatedAt: foreignGraph.updatedAt.toISOString() })).status
  ).toBe(403);
  expect((await prisma.knowledgeGraph.findUniqueOrThrow({ where: { id: foreignGraph.id } })).isDefault).toBe(
    true
  );
  const body = { expectedUpdatedAt: target.updatedAt.toISOString() };
  expect((await send(target.id, { ...body, name: "forged" })).status).toBe(400);
  expect((await send(target.id, body, "?unknown=true")).status).toBe(400);
  const peer = await updateKnowledgeGraph(f.organization.id, target.id, {
    ...body,
    name: "Concurrent peer edit",
  });
  expect((await send(target.id, body)).status).toBe(409);
  expect((await prisma.knowledgeGraph.findUniqueOrThrow({ where: { id: previous.id } })).isDefault).toBe(
    true
  );
  const response = await send(target.id, { expectedUpdatedAt: peer.updatedAt.toISOString() });
  expect(response.status).toBe(200);
  const { data } = await response.json();
  const committed = await prisma.knowledgeGraph.findUniqueOrThrow({ where: { id: target.id } });
  expect(data).toMatchObject({
    id: target.id,
    isDefault: true,
    updatedAt: committed.updatedAt.toISOString(),
    previousDefaultId: previous.id,
  });
  await updateKnowledgeGraph(f.organization.id, target.id, {
    expectedUpdatedAt: data.updatedAt,
    name: "Later peer edit",
  });
  await expect(
    updateKnowledgeGraph(f.organization.id, target.id, {
      expectedUpdatedAt: data.updatedAt,
      name: "Stale dialog edit",
    })
  ).rejects.toThrow("changed");
  expect((await prisma.knowledgeGraph.findUniqueOrThrow({ where: { id: target.id } })).name).toBe(
    "Later peer edit"
  );
});

test("workspace assignments are scoped to the session's organization and reject an incomplete oversized picker", async () => {
  await createUser("workspace-picker@example.com", "Correct-Horse1", "Workspace owner");
  const { cookie, userId } = await signIn("workspace-picker@example.com", "Correct-Horse1");
  const f = await fixture();
  await prisma.membership.create({
    data: { organizationId: f.organization.id, userId, role: "owner", accepted: true },
  });
  const foreign = await prisma.organization.create({ data: { name: "Another picker organization" } });
  await synchronizeAuthzedIntegrationFixture();
  const { GET } = await import("../../workspaces/route");
  const send = (organizationId: string) => {
    const request = new NextRequest(
      `http://localhost:3000/api/internal/knowledge-graphs/workspaces?organizationId=${organizationId}`,
      { headers: { cookie, ...SAME_ORIGIN_HEADERS } }
    );
    setHeadersInFlight(request.headers);
    return GET(request, { params: Promise.resolve({}) });
  };
  expect((await send(foreign.id)).status).toBe(403);
  const [graph] = await getKnowledgeGraphs(f.organization.id);
  const initial = await prisma.workspace.count({ where: { organizationId: f.organization.id } });
  await prisma.workspace.createMany({
    data: Array.from({ length: KNOWLEDGE_GRAPH_WORKSPACE_PICKER_LIMIT - initial }, (_, index) => ({
      organizationId: f.organization.id,
      knowledgeGraphId: graph.id,
      name: `Workspace ${index}`,
    })),
  });
  const full = await send(f.organization.id);
  expect(full.status).toBe(200);
  expect((await full.json()).data).toHaveLength(KNOWLEDGE_GRAPH_WORKSPACE_PICKER_LIMIT);
  await prisma.workspace.create({
    data: { organizationId: f.organization.id, knowledgeGraphId: graph.id, name: "Overflow workspace" },
  });
  expect((await send(f.organization.id)).status).toBe(413);
});
