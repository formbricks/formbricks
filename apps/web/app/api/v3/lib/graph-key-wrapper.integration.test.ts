import { NextRequest } from "next/server";
import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  PATCH as patchGraph,
  GET as readGraph,
} from "@/app/api/v3/knowledge-graphs/[knowledgeGraphId]/route";
import { GET as listGraphs } from "@/app/api/v3/knowledge-graphs/route";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { setApiKeyKnowledgeGraphAccess } from "@/modules/ee/knowledge-graphs/lib/credential-access";
import { getKnowledgeGraphs } from "@/modules/ee/knowledge-graphs/lib/service";
import { createApiKey } from "@/modules/organization/settings/api-keys/lib/api-key";
import { withV3ApiWrapper } from "./api-wrapper";
import { successResponse } from "./response";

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

test("only an opted-in graph route accepts a real key with named graph access and no workspace grants", async () => {
  const organization = await prisma.organization.create({ data: { name: "Graph-only API access" } });
  const user = await prisma.user.create({
    data: { name: "Graph key owner", email: "graph-key-wrapper@example.com" },
  });
  await prisma.membership.create({
    data: { organizationId: organization.id, userId: user.id, role: "owner", accepted: true },
  });
  const key = await createApiKey(organization.id, user.id, {
    label: "Named graph only",
    organizationAccess: { accessControl: { read: false, write: false } },
    workspacePermissions: [],
  });
  const [graph] = await getKnowledgeGraphs(organization.id);
  await setApiKeyKnowledgeGraphAccess(organization.id, key.id, {
    expectedUpdatedAt: null,
    canCreate: false,
    grants: [{ graphId: graph.id, permission: "read" }],
  });
  const request = () =>
    new NextRequest("http://localhost:18300/api/v3/knowledge-graphs", {
      headers: { "x-api-key": key.actualKey },
    });
  const ordinary = withV3ApiWrapper({
    auth: "apiKey",
    rateLimit: false,
    handler: ({ authentication }) => successResponse(authentication),
  });
  const graphRoute = withV3ApiWrapper({
    auth: "apiKey",
    rateLimit: false,
    allowKnowledgeGraphOnlyApiKey: true,
    handler: ({ authentication }) => successResponse(authentication),
  });
  expect((await ordinary(request(), undefined)).status).toBe(401);
  const response = await graphRoute(request(), undefined);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    data: {
      apiKeyId: key.id,
      organizationId: organization.id,
      workspacePermissions: [],
      knowledgeGraphScopes: ["knowledgeGraphs:read"],
    },
  });
  const listResponse = await listGraphs(
    new NextRequest(`http://localhost:18300/api/v3/knowledge-graphs?organizationId=${organization.id}`, {
      headers: { "x-api-key": key.actualKey },
    }),
    undefined
  );
  expect(listResponse.status).toBe(200);
  expect(await listResponse.json()).toMatchObject({ data: [{ id: graph.id }] });
  const graphResponse = await readGraph(
    new NextRequest(`http://localhost:18300/api/v3/knowledge-graphs/${graph.id}`, {
      headers: { "x-api-key": key.actualKey },
    }),
    { params: Promise.resolve({ knowledgeGraphId: graph.id }) }
  );
  expect(graphResponse.status).toBe(200);
  expect(await graphResponse.json()).toMatchObject({
    data: { id: graph.id, document: { schemaVersion: 1 } },
  });
  const encoder = new TextEncoder();
  const malformedJson = new Uint8Array([
    ...encoder.encode(`{"expectedUpdatedAt":"${graph.updatedAt.toISOString()}","name":"bad`),
    0xff,
    ...encoder.encode('"}'),
  ]);
  const malformedResponse = await patchGraph(
    new NextRequest(`http://localhost:18300/api/v3/knowledge-graphs/${graph.id}`, {
      method: "PATCH",
      headers: { "x-api-key": key.actualKey, "content-type": "application/json" },
      body: malformedJson,
    }),
    { params: Promise.resolve({ knowledgeGraphId: graph.id }) }
  );
  expect(malformedResponse.status).toBe(400);
  const saved = await prisma.apiKeyKnowledgeGraphAccess.findUniqueOrThrow({ where: { apiKeyId: key.id } });
  await setApiKeyKnowledgeGraphAccess(organization.id, key.id, {
    expectedUpdatedAt: saved.updatedAt.toISOString(),
    canCreate: false,
    grants: [],
  });
  expect((await graphRoute(request(), undefined)).status).toBe(401);
});
