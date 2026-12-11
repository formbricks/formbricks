import { NextRequest } from "next/server";
import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { BASE_URL, createUser, signIn } from "@/integration/oauth-flow";
import { resetDb } from "@/integration/reset-db";
import { authenticateApiKeyFromHeaders } from "@/modules/api/lib/api-key-auth";
import { getApiKeyKnowledgeGraphAccess } from "@/modules/ee/knowledge-graphs/lib/credential-access";
import { getKnowledgeGraphs } from "@/modules/ee/knowledge-graphs/lib/service";
import { createApiKey } from "@/modules/organization/settings/api-keys/lib/api-key";
import { GET, PATCH } from "../[credentialType]/[credentialId]/route";
import { GET as GET_OPTIONS } from "../options/route";

const frameworkRequest = vi.hoisted(() => ({ headers: new Headers(), tasks: new Array<() => unknown>() }));
// Only Next's request/lifecycle adapters are supplied by the harness. Session verification, the
// live PostgreSQL session gate, grant authorization and storage all use production code.
vi.mock("next/headers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/headers")>()),
  headers: async () => frameworkRequest.headers,
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: Parameters<typeof import("next/server").after>[0]) => {
    frameworkRequest.tasks.push(typeof task === "function" ? task : () => task);
  },
}));
vi.mock("@/modules/ee/license-check/lib/license", () => ({
  getEnterpriseLicense: async () => ({
    active: true,
    status: "active",
    features: { feedbackDirectories: true, accessControl: true },
  }),
  getLicenseFeatures: async () => ({ feedbackDirectories: true, accessControl: true, auditLogs: false }),
}));

beforeEach(async () => {
  frameworkRequest.headers = new Headers();
  frameworkRequest.tasks.length = 0;
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});
afterAll(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});

test("credential issuance requires a live owner session and a same-origin write", async () => {
  await createUser("credential-route-owner@example.com", "Correct-Horse1", "Credential route owner");
  const { cookie, userId } = await signIn("credential-route-owner@example.com", "Correct-Horse1");
  const organization = await prisma.organization.create({
    data: { name: "Session-only credential controls" },
  });
  await prisma.membership.create({
    data: { organizationId: organization.id, userId, role: "owner", accepted: true },
  });
  const workspace = await prisma.workspace.create({
    data: { organizationId: organization.id, name: "Authorized workspace" },
  });
  const key = await createApiKey(organization.id, userId, {
    label: "Real machine credential",
    organizationAccess: { accessControl: { read: true, write: true } },
    workspacePermissions: [{ workspaceId: workspace.id, permission: "manage" }],
  });
  const [graph] = await getKnowledgeGraphs(organization.id);
  await synchronizeAuthzedIntegrationFixture();
  const url = `${BASE_URL}/api/internal/knowledge-graph-credentials/apiKey/${key.id}?organizationId=${organization.id}`;
  const props = { params: Promise.resolve({ credentialType: "apiKey", credentialId: key.id }) };
  const invoke = async (method: "GET" | "PATCH", headers: HeadersInit, body?: unknown) => {
    const incoming = new NextRequest(url, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    frameworkRequest.headers = new Headers(incoming.headers);
    const response = await (method === "GET" ? GET(incoming, props) : PATCH(incoming, props));
    for (const task of frameworkRequest.tasks.splice(0)) await task();
    return response;
  };
  const machineHeaders = new Headers({ "x-api-key": key.actualKey });
  expect(await authenticateApiKeyFromHeaders(machineHeaders)).toMatchObject({ apiKeyId: key.id });
  expect((await invoke("GET", machineHeaders)).status).toBe(401);
  expect((await invoke("GET", {})).status).toBe(401);
  // The browser-only route takes its signed session even when a machine header is also present.
  const mixed = new Headers(machineHeaders);
  mixed.set("cookie", cookie);
  expect((await invoke("GET", mixed)).status).toBe(200);

  const body = {
    expectedUpdatedAt: null,
    canCreate: true,
    grants: [{ graphId: graph.id, permission: "manage" }],
  };
  const crossSite = {
    cookie,
    origin: "https://attacker.example",
    "sec-fetch-site": "cross-site",
    "content-type": "application/json",
  };
  expect((await invoke("PATCH", crossSite, body)).status).toBe(403);
  expect(await getApiKeyKnowledgeGraphAccess(organization.id, key.id)).toMatchObject({
    canCreate: false,
    grants: [],
  });
  const sameOrigin = {
    cookie,
    origin: BASE_URL,
    "sec-fetch-site": "same-origin",
    "content-type": "application/json",
  };
  expect((await invoke("PATCH", sameOrigin, body)).status).toBe(200);
  expect(await getApiKeyKnowledgeGraphAccess(organization.id, key.id)).toMatchObject({
    canCreate: true,
    grants: [{ graphId: graph.id, permission: "manage" }],
  });
  expect((await invoke("PATCH", sameOrigin, { ...body, userId })).status).toBe(400);
  const invokeOptions = async (query: Record<string, string>, headers: HeadersInit) => {
    const optionsUrl = new URL(`${BASE_URL}/api/internal/knowledge-graph-credentials/options`);
    optionsUrl.search = new URLSearchParams({
      organizationId: organization.id,
      type: "apiKey",
      ...query,
    }).toString();
    const request = new NextRequest(optionsUrl, { headers });
    frameworkRequest.headers = new Headers(request.headers);
    const response = await GET_OPTIONS(request, { params: Promise.resolve({}) });
    for (const task of frameworkRequest.tasks.splice(0)) await task();
    return response;
  };
  const options = await invokeOptions({}, { cookie });
  expect(options.status).toBe(200);
  expect(await options.json()).toEqual({
    data: { items: [{ id: key.id, name: "Real machine credential" }], nextCursor: null },
  });
  expect((await invokeOptions({}, machineHeaders)).status).toBe(401);
  expect((await invokeOptions({ search: "x".repeat(200) }, { cookie })).status).toBe(200);
  expect((await invokeOptions({ search: "x".repeat(201) }, { cookie })).status).toBe(400);
  expect((await invokeOptions({ type: "organization" }, { cookie })).status).toBe(400);
  expect((await invokeOptions({ userId }, { cookie })).status).toBe(400);
  // A cached signed cookie cannot keep issuing privileges after its authoritative session is gone.
  await prisma.session.deleteMany({ where: { userId } });
  expect((await invoke("GET", { cookie })).status).toBe(401);
  expect((await invokeOptions({}, { cookie })).status).toBe(401);
});

test.each(["apiKey", "mcpGrant"] as const)(
  "%s credential metadata rejects embedded NUL with a returned valid sibling",
  async (type) => {
    await createUser("search-nul-owner@example.com", "Correct-Horse1", "Search owner");
    const { cookie, userId } = await signIn("search-nul-owner@example.com", "Correct-Horse1");
    const organization = await prisma.organization.create({ data: { name: "Search boundary" } });
    await prisma.membership.create({
      data: { organizationId: organization.id, userId, role: "owner", accepted: true },
    });
    let rowId: string;
    if (type === "apiKey") {
      const row = await prisma.apiKey.create({
        data: {
          organizationId: organization.id,
          label: "Valid search credential",
          hashedKey: "search-synthetic-hash",
        },
      });
      rowId = row.id;
    } else {
      const client = await prisma.oauthClient.create({
        data: { clientId: "search-nul-client", name: "Valid search credential", redirectUris: [] },
      });
      const row = await prisma.mcpGrant.create({ data: { userId, clientId: client.clientId } });
      rowId = row.id;
    }
    await synchronizeAuthzedIntegrationFixture();
    const invoke = async (search: string) => {
      const url = new URL(`${BASE_URL}/api/internal/knowledge-graph-credentials/options`);
      url.search = new URLSearchParams({ organizationId: organization.id, type, search }).toString();
      const request = new NextRequest(url, { headers: { cookie } });
      frameworkRequest.headers = new Headers(request.headers);
      const response = await GET_OPTIONS(request, { params: Promise.resolve({}) });
      for (const task of frameworkRequest.tasks.splice(0)) await task();
      return response;
    };
    const valid = await invoke("");
    expect(valid.status).toBe(200);
    expect(await valid.json()).toEqual({
      data: { items: [{ id: rowId, name: "Valid search credential" }], nextCursor: null },
    });
    const invalid = await invoke("x\u0000y");
    expect(invalid.status).toBe(400);
  }
);
