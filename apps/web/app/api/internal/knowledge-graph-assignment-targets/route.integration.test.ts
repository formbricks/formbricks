import { NextRequest } from "next/server";
import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { BASE_URL, createUser, signIn } from "@/integration/oauth-flow";
import { resetDb } from "@/integration/reset-db";
import { GET } from "./route";

const licenseAuthority = vi.hoisted(() => ({ datasets: true }));
const frameworkRequest = vi.hoisted(() => ({ headers: new Headers(), tasks: new Array<() => unknown>() }));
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
// Only the external licence authority and Next request lifecycle are synthetic.
vi.mock("@/modules/ee/license-check/lib/license", () => ({
  getEnterpriseLicense: async () => ({
    active: true,
    status: "active",
    features: { feedbackDirectories: licenseAuthority.datasets, accessControl: true },
  }),
  getLicenseFeatures: async () => ({
    feedbackDirectories: licenseAuthority.datasets,
    accessControl: true,
    auditLogs: false,
  }),
}));

beforeEach(async () => {
  licenseAuthority.datasets = true;
  frameworkRequest.headers = new Headers();
  frameworkRequest.tasks.length = 0;
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});
afterAll(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});

const fixture = async (role: "owner" | "manager" | "member" | "billing" = "owner") => {
  await createUser("assignment-targets@example.com", "Correct-Horse1", "Assignment targets");
  const { cookie, userId } = await signIn("assignment-targets@example.com", "Correct-Horse1");
  const organization = await prisma.organization.create({ data: { name: "Business context" } });
  await prisma.membership.create({
    data: { organizationId: organization.id, userId, role, accepted: true },
  });
  await synchronizeAuthzedIntegrationFixture();
  const invoke = async (query: Record<string, string> = {}, headers: HeadersInit = { cookie }) => {
    const url = new URL("/api/internal/knowledge-graph-assignment-targets", BASE_URL);
    url.search = new URLSearchParams({
      organizationId: organization.id,
      type: "workspace",
      ...query,
    }).toString();
    const request = new NextRequest(url, { headers });
    frameworkRequest.headers = new Headers(request.headers);
    const response = await GET(request, { params: Promise.resolve({}) });
    for (const task of frameworkRequest.tasks.splice(0)) await task();
    return response;
  };
  return { organization, userId, cookie, invoke };
};

test("an owner pages through only the receiving organization's workspace names", async () => {
  const f = await fixture();
  await prisma.workspace.createMany({
    data: Array.from({ length: 21 }, (_, index) => ({
      organizationId: f.organization.id,
      name: `Product team ${index}`,
    })),
  });
  const foreign = await prisma.organization.create({ data: { name: "Foreign organization" } });
  await prisma.workspace.create({ data: { organizationId: foreign.id, name: "PRIVATE-FOREIGN-WORKSPACE" } });
  await synchronizeAuthzedIntegrationFixture();
  const first = await f.invoke();
  expect(first.status).toBe(200);
  const { data: page } = await first.json();
  expect(page.items).toHaveLength(20);
  expect(page.nextCursor).toEqual(expect.any(String));
  const next = await f.invoke({ after: page.nextCursor });
  expect(next.status).toBe(200);
  const { data: last } = await next.json();
  expect(last.items).toHaveLength(1);
  expect(last.nextCursor).toBeNull();
  const items = [...page.items, ...last.items];
  expect(new Set(items.map(({ id }) => id)).size).toBe(21);
  expect(items.map(({ name }) => name).sort()).toEqual(
    Array.from({ length: 21 }, (_, index) => `Product team ${index}`).sort()
  );
  expect(Object.keys(items[0]).sort()).toEqual(["id", "name"]);
});

test("search finds retained datasets in the receiving organization without requiring a workspace", async () => {
  const f = await fixture();
  const dataset = await prisma.feedbackDirectory.create({
    data: { organizationId: f.organization.id, name: "Retention context" },
  });
  const foreign = await prisma.organization.create({ data: { name: "Other organization" } });
  await prisma.feedbackDirectory.create({
    data: { organizationId: foreign.id, name: "Retention context private" },
  });
  const response = await f.invoke({ type: "dataset", search: "RETENTION" });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    data: { items: [{ id: dataset.id, name: "Retention context" }], nextCursor: null },
  });
  const empty = await f.invoke({ type: "dataset", search: "missing context" });
  expect(empty.status).toBe(200);
  expect(await empty.json()).toEqual({ data: { items: [], nextCursor: null } });
});

test.each(["manager", "member", "billing"] as const)(
  "the target inventory requires organization administration: %s",
  async (role) => {
    const f = await fixture(role);
    const response = await f.invoke();
    expect(response.status).toBe(role === "manager" ? 200 : 403);
    if (role !== "manager") expect(await response.text()).not.toContain("items");
  }
);

test("missing, foreign, expired-session and unlicensed callers cannot inventory references", async () => {
  const f = await fixture();
  const foreign = await prisma.organization.create({ data: { name: "PRIVATE-FOREIGN-ORGANIZATION" } });
  await prisma.workspace.create({ data: { organizationId: foreign.id, name: "PRIVATE-FOREIGN-REFERENCE" } });
  await synchronizeAuthzedIntegrationFixture();
  expect((await f.invoke({}, {})).status).toBe(401);
  const denied = await f.invoke({ organizationId: foreign.id });
  expect(denied.status).toBe(403);
  expect(await denied.text()).not.toContain("PRIVATE-FOREIGN");
  licenseAuthority.datasets = false;
  expect((await f.invoke()).status).toBe(403);
  licenseAuthority.datasets = true;
  await prisma.session.deleteMany({ where: { userId: f.userId } });
  expect((await f.invoke()).status).toBe(401);
});

test("the real wrapper bounds search and refuses unsupported query fields before reading targets", async () => {
  const f = await fixture();
  expect((await f.invoke({ search: "x".repeat(200) })).status).toBe(200);
  const invalidQueries: Record<string, string>[] = [
    { search: "x".repeat(201) },
    { after: "not-an-id" },
    { type: "organization" },
    { canManage: "true" },
  ];
  for (const query of invalidQueries) {
    expect((await f.invoke(query)).status).toBe(400);
  }
});

test.each(["workspace", "dataset"] as const)(
  "%s metadata rejects embedded NUL with a returned valid sibling",
  async (type) => {
    const f = await fixture();
    const row =
      type === "workspace"
        ? await prisma.workspace.create({
            data: { organizationId: f.organization.id, name: "Valid search context" },
          })
        : await prisma.feedbackDirectory.create({
            data: { organizationId: f.organization.id, name: "Valid search context" },
          });
    const valid = await f.invoke({ type, search: "" });
    expect(valid.status).toBe(200);
    expect(await valid.json()).toEqual({
      data: { items: [{ id: row.id, name: row.name }], nextCursor: null },
    });
    const invalid = await f.invoke({ type, search: "x\u0000y" });
    expect(invalid.status).toBe(400);
  }
);
