import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { zKnowledgeGraphResource, zKnowledgeGraphSummary } from "@formbricks/api-v3-schemas";
import { prisma } from "@formbricks/database";
import type { TAuthenticationApiKey } from "@formbricks/types/auth";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { getKnowledgeGraphs } from "@/modules/ee/knowledge-graphs/lib/service";
import { createKnowledgeGraph } from "@/modules/ee/knowledge-graphs/lib/service";
import {
  archiveV3KnowledgeGraph,
  createV3KnowledgeGraph,
  getV3KnowledgeGraph,
  getV3KnowledgeGraphArchiveImpact,
  listV3KnowledgeGraphs,
  setV3KnowledgeGraphDefault,
  updateV3KnowledgeGraph,
} from "./operations";

const licenseAuthority = vi.hoisted(() => ({ active: true, datasets: true }));
vi.mock("@/modules/ee/license-check/lib/license", () => ({
  getEnterpriseLicense: () =>
    Promise.resolve({
      active: licenseAuthority.active,
      status: "active",
      features: { feedbackDirectories: licenseAuthority.datasets, accessControl: true },
    }),
}));
beforeEach(async () => {
  licenseAuthority.active = true;
  licenseAuthority.datasets = true;
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});
afterAll(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});

test("an organization owner reads its complete current graph through the public operation", async () => {
  const organization = await prisma.organization.create({ data: { name: "Public graph API" } });
  const user = await prisma.user.create({ data: { name: "Owner", email: "graph-api-owner@example.com" } });
  await prisma.membership.create({
    data: { organizationId: organization.id, userId: user.id, role: "owner", accepted: true },
  });
  const [graph] = await getKnowledgeGraphs(organization.id);
  await synchronizeAuthzedIntegrationFixture();
  const response = await getV3KnowledgeGraph({
    authentication: { user: { id: user.id }, expires: "2099-01-01T00:00:00.000Z" },
    knowledgeGraphId: graph.id,
    requestId: "native-graph-read",
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    data: { id: graph.id, revision: 1, document: { schemaVersion: 1, sections: [] } },
  });
});

const fixture = async (role: "owner" | "manager" | "member" | "billing" = "owner") => {
  const organization = await prisma.organization.create({ data: { name: "Graph operation boundaries" } });
  const user = await prisma.user.create({
    data: { name: "Graph API caller", email: `graph-${organization.id}@example.com` },
  });
  await prisma.membership.create({
    data: { organizationId: organization.id, userId: user.id, role, accepted: true },
  });
  const [graph] = await getKnowledgeGraphs(organization.id);
  await synchronizeAuthzedIntegrationFixture();
  const context = {
    authentication: { user: { id: user.id }, expires: "2099-01-01T00:00:00.000Z" },
    requestId: "native-graph-operation",
  };
  return { organization, user, graph, context };
};
const parseGraph = async (response: Response, status = 200) => {
  expect(response.status).toBe(status);
  return zKnowledgeGraphResource.parse((await response.json()).data);
};

test("an outdated archive review preserves references and reloading exposes the current graph name", async () => {
  const f = await fixture();
  const workspace = await prisma.workspace.create({
    data: { organizationId: f.organization.id, name: "Reviewed workspace" },
  });
  const replacement = await createKnowledgeGraph(f.organization.id, {
    name: "Replacement context",
    idempotencyKey: crypto.randomUUID(),
  });
  const params = { ...f.context, knowledgeGraphId: f.graph.id };
  const preview = await getV3KnowledgeGraphArchiveImpact(params);
  expect(preview.status).toBe(200);
  const { data: old } = await preview.json();
  await parseGraph(
    await updateV3KnowledgeGraph({
      ...params,
      body: { expectedUpdatedAt: f.graph.updatedAt.toISOString(), name: "Current context name" },
    })
  );
  const refused = await archiveV3KnowledgeGraph({
    ...params,
    body: { expectedImpactHash: old.hash, replacementKnowledgeGraphId: replacement.id },
  });
  expect(refused.status).toBe(409);
  const fresh = await getV3KnowledgeGraphArchiveImpact(params);
  expect(fresh.status).toBe(200);
  const { data: current } = await fresh.json();
  expect(current).toMatchObject({
    name: "Current context name",
    isDefault: true,
    workspaces: [{ id: workspace.id, name: "Reviewed workspace" }],
    workspaceIds: [workspace.id],
  });
  expect(current.hash).not.toBe(old.hash);
  expect(
    (
      await archiveV3KnowledgeGraph({
        ...params,
        body: { expectedImpactHash: current.hash, replacementKnowledgeGraphId: replacement.id },
      })
    ).status
  ).toBe(200);
});

test("reads and renames stored historical content above current edit caps without weakening writes", async () => {
  const f = await fixture();
  const document = {
    schemaVersion: 1,
    sections: Array.from({ length: 101 }, (_, index) => ({
      id: `historical-${index}`,
      name: "Historical section",
      description: "Retained business context",
      items: [],
    })),
  };
  const historical = await prisma.knowledgeGraph.create({
    data: { organizationId: f.organization.id, name: "Historical stored graph", document },
  });
  await synchronizeAuthzedIntegrationFixture();
  const read = await getV3KnowledgeGraph({ ...f.context, knowledgeGraphId: historical.id });
  expect(read.status).toBe(200);
  const { data } = await read.json();
  expect(data.document.sections).toHaveLength(101);
  expect(zKnowledgeGraphResource.safeParse(data).success).toBe(true);
  const renamed = await parseGraph(
    await updateV3KnowledgeGraph({
      ...f.context,
      knowledgeGraphId: historical.id,
      body: { expectedUpdatedAt: data.updatedAt, name: "Historical context renamed" },
    })
  );
  expect(renamed.document.sections).toHaveLength(101);
  const refused = await updateV3KnowledgeGraph({
    ...f.context,
    knowledgeGraphId: historical.id,
    body: { expectedUpdatedAt: renamed.updatedAt, document },
  });
  expect(refused.status).toBe(413);
  expect(
    await parseGraph(await getV3KnowledgeGraph({ ...f.context, knowledgeGraphId: historical.id }))
  ).toEqual(renamed);
});

test.each(["owner", "manager"] as const)(
  "%s creates idempotently and replaces complete content with stale-write protection",
  async (role) => {
    const f = await fixture(role);
    const body = {
      name: "Products",
      idempotencyKey: crypto.randomUUID(),
      document: { schemaVersion: 1, sections: [] },
    };
    const request = { ...f.context, organizationId: f.organization.id, body };
    const graph = await parseGraph(await createV3KnowledgeGraph(request), 201);
    expect((await parseGraph(await createV3KnowledgeGraph(request), 201)).id).toBe(graph.id);
    expect((await createV3KnowledgeGraph({ ...request, body: { ...body, name: "Different" } })).status).toBe(
      409
    );
    const updated = await parseGraph(
      await updateV3KnowledgeGraph({
        ...f.context,
        knowledgeGraphId: graph.id,
        body: { expectedUpdatedAt: graph.updatedAt, name: "Checkout" },
      })
    );
    expect(updated).toMatchObject({ name: "Checkout", revision: 2 });
    expect(
      (
        await updateV3KnowledgeGraph({
          ...f.context,
          knowledgeGraphId: graph.id,
          body: { expectedUpdatedAt: graph.updatedAt, name: "Stale" },
        })
      ).status
    ).toBe(409);
    expect(
      (
        await updateV3KnowledgeGraph({
          ...f.context,
          knowledgeGraphId: graph.id,
          body: {
            expectedUpdatedAt: updated.updatedAt,
            document: { schemaVersion: 1, sections: [], grants: [] },
          },
        })
      ).status
    ).toBe(400);
    expect(
      (
        await updateV3KnowledgeGraph({
          ...f.context,
          knowledgeGraphId: graph.id,
          body: {
            expectedUpdatedAt: updated.updatedAt,
            document: {
              schemaVersion: 1,
              sections: [{ id: "unicode", name: "Invalid \ud800", description: "", items: [] }],
            },
          },
        })
      ).status
    ).toBe(400);
    const unchanged = await parseGraph(
      await getV3KnowledgeGraph({ ...f.context, knowledgeGraphId: graph.id })
    );
    expect(unchanged).toEqual(updated);
    const list = await listV3KnowledgeGraphs({ ...f.context, organizationId: f.organization.id });
    expect(list.status).toBe(200);
    const payload = await list.json();
    expect(payload.data).toHaveLength(2);
    expect(payload.data).not.toContainEqual(expect.objectContaining({ document: expect.anything() }));
  }
);

test.each(["member", "billing"] as const)(
  "%s cannot list, read, create or edit organization graphs",
  async (role) => {
    const f = await fixture(role);
    expect((await listV3KnowledgeGraphs({ ...f.context, organizationId: f.organization.id })).status).toBe(
      403
    );
    expect((await getV3KnowledgeGraph({ ...f.context, knowledgeGraphId: f.graph.id })).status).toBe(403);
    expect(
      (
        await createV3KnowledgeGraph({
          ...f.context,
          organizationId: f.organization.id,
          body: { name: "Forbidden", idempotencyKey: crypto.randomUUID() },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await updateV3KnowledgeGraph({
          ...f.context,
          knowledgeGraphId: f.graph.id,
          body: { expectedUpdatedAt: f.graph.updatedAt.toISOString(), name: "Forbidden" },
        })
      ).status
    ).toBe(403);
  }
);

test("the Knowledge Graphs API key flag, not broad organization access, decides inventory and writes", async () => {
  const f = await fixture();
  const other = await createKnowledgeGraph(f.organization.id, {
    name: "Second graph",
    idempotencyKey: crypto.randomUUID(),
  });
  const foreign = await prisma.organization.create({ data: { name: "Foreign graph owner" } });
  const [foreignGraph] = await getKnowledgeGraphs(foreign.id);
  const createKey = (label: string, organizationAccess: TAuthenticationApiKey["organizationAccess"]) =>
    prisma.apiKey.create({
      data: { organizationId: f.organization.id, label, hashedKey: `synthetic-${label}`, organizationAccess },
    });
  const generic = await createKey("generic", { accessControl: { read: true, write: true } });
  const reader = await createKey("reader", {
    accessControl: { read: false, write: false },
    knowledgeGraphs: { read: true, write: false },
  });
  const writer = await createKey("writer", {
    accessControl: { read: false, write: false },
    knowledgeGraphs: { read: true, write: true },
  });
  await synchronizeAuthzedIntegrationFixture();
  const contextFor = (key: typeof generic) => ({
    authentication: {
      type: "apiKey",
      apiKeyId: key.id,
      organizationId: f.organization.id,
      workspacePermissions: [],
      organizationAccess: key.organizationAccess as TAuthenticationApiKey["organizationAccess"],
    } satisfies TAuthenticationApiKey,
    requestId: "native-graph-flag",
  });
  // Access control, even with write, confers no Knowledge Graph authority.
  const broad = contextFor(generic);
  expect((await getV3KnowledgeGraph({ ...broad, knowledgeGraphId: f.graph.id })).status).toBe(403);
  // A read flag reads every graph in its own organization, and nothing in another one.
  const context = contextFor(reader);
  await parseGraph(await getV3KnowledgeGraph({ ...context, knowledgeGraphId: f.graph.id }));
  await parseGraph(await getV3KnowledgeGraph({ ...context, knowledgeGraphId: other.id }));
  const list = await listV3KnowledgeGraphs({ ...context, organizationId: f.organization.id });
  const listedGraphs = z.object({ data: z.array(zKnowledgeGraphSummary) }).parse(await list.json());
  expect(listedGraphs.data.map(({ id }) => id).sort()).toEqual([f.graph.id, other.id].sort());
  expect((await listV3KnowledgeGraphs({ ...context, organizationId: foreign.id })).status).toBe(403);
  const denied = await getV3KnowledgeGraph({ ...context, knowledgeGraphId: foreignGraph.id });
  const absent = await getV3KnowledgeGraph({ ...context, knowledgeGraphId: "absentgraphid" });
  expect(denied.status).toBe(403);
  expect(await denied.text()).toBe(await absent.text());
  // It cannot manage: no edit and no create.
  expect(
    (
      await updateV3KnowledgeGraph({
        ...context,
        knowledgeGraphId: f.graph.id,
        body: { expectedUpdatedAt: f.graph.updatedAt.toISOString(), name: "Reader edit" },
      })
    ).status
  ).toBe(403);
  expect(
    (
      await createV3KnowledgeGraph({
        ...context,
        organizationId: f.organization.id,
        body: { name: "Reader create", idempotencyKey: crypto.randomUUID() },
      })
    ).status
  ).toBe(403);
  // A write flag manages its own organization's graphs, never a foreign one.
  const managing = contextFor(writer);
  await parseGraph(
    await updateV3KnowledgeGraph({
      ...managing,
      knowledgeGraphId: f.graph.id,
      body: { expectedUpdatedAt: f.graph.updatedAt.toISOString(), name: "Managed context" },
    })
  );
  expect(
    (
      await updateV3KnowledgeGraph({
        ...managing,
        knowledgeGraphId: foreignGraph.id,
        body: { expectedUpdatedAt: foreignGraph.updatedAt.toISOString(), name: "Foreign edit" },
      })
    ).status
  ).toBe(403);
  expect((await prisma.knowledgeGraph.findUniqueOrThrow({ where: { id: foreignGraph.id } })).revision).toBe(
    1
  );
});

test.each(["active", "datasets"] as const)(
  "loss of %s entitlement refuses graph reads and writes without changing content",
  async (field) => {
    const f = await fixture();
    licenseAuthority[field] = false;
    expect((await getV3KnowledgeGraph({ ...f.context, knowledgeGraphId: f.graph.id })).status).toBe(403);
    expect(
      (
        await updateV3KnowledgeGraph({
          ...f.context,
          knowledgeGraphId: f.graph.id,
          body: { expectedUpdatedAt: f.graph.updatedAt.toISOString(), name: "Denied" },
        })
      ).status
    ).toBe(403);
    expect((await prisma.knowledgeGraph.findUniqueOrThrow({ where: { id: f.graph.id } })).revision).toBe(1);
  }
);

test("archive requires a reviewed impact and explicit management of its replacement", async () => {
  const f = await fixture();
  const replacement = await createKnowledgeGraph(f.organization.id, {
    name: "Replacement",
    idempotencyKey: crypto.randomUUID(),
  });
  await synchronizeAuthzedIntegrationFixture();
  const impact = await getV3KnowledgeGraphArchiveImpact({ ...f.context, knowledgeGraphId: f.graph.id });
  expect(impact.status).toBe(200);
  const { data } = await impact.json();
  expect(
    (
      await archiveV3KnowledgeGraph({
        ...f.context,
        knowledgeGraphId: f.graph.id,
        body: { expectedImpactHash: data.hash },
      })
    ).status
  ).toBe(409);
  const key = await prisma.apiKey.create({
    data: {
      organizationId: f.organization.id,
      label: "Archive reader",
      hashedKey: "synthetic-archive-reader",
      organizationAccess: {
        accessControl: { read: false, write: false },
        knowledgeGraphs: { read: true, write: false },
      },
    },
  });
  await synchronizeAuthzedIntegrationFixture();
  const authentication: TAuthenticationApiKey = {
    type: "apiKey",
    apiKeyId: key.id,
    organizationId: f.organization.id,
    workspacePermissions: [],
    organizationAccess: {
      accessControl: { read: false, write: false },
      knowledgeGraphs: { read: true, write: false },
    },
  };
  const body = { expectedImpactHash: data.hash, replacementKnowledgeGraphId: replacement.id };
  expect(
    (
      await archiveV3KnowledgeGraph({
        authentication,
        requestId: "replacement-grant",
        knowledgeGraphId: f.graph.id,
        body,
      })
    ).status
  ).toBe(403);
  const archived = await archiveV3KnowledgeGraph({ ...f.context, knowledgeGraphId: f.graph.id, body });
  expect(archived.status).toBe(200);
  expect(await prisma.knowledgeGraph.findUniqueOrThrow({ where: { id: f.graph.id } })).toMatchObject({
    isDefault: false,
    archivedAt: expect.any(Date),
  });
  expect(await prisma.knowledgeGraph.findUniqueOrThrow({ where: { id: replacement.id } })).toMatchObject({
    isDefault: true,
  });
});

test("only a manager of the graph's own organization sets the default", async () => {
  const f = await fixture();
  const replacement = await createKnowledgeGraph(f.organization.id, {
    name: "Replacement default",
    document: { schemaVersion: 1, sections: [] },
    idempotencyKey: crypto.randomUUID(),
  });
  const foreign = await fixture();
  const member = await fixture("member");
  await synchronizeAuthzedIntegrationFixture();
  const isDefault = async (id: string) =>
    (await prisma.knowledgeGraph.findUniqueOrThrow({ where: { id } })).isDefault;

  // Another organization's owner is refused, and nothing moves.
  const crossOrganization = await setV3KnowledgeGraphDefault({
    ...foreign.context,
    knowledgeGraphId: replacement.id,
  });
  expect(crossOrganization.status).toBe(403);
  // A member of the organization can't manage its graphs either.
  expect(
    (await setV3KnowledgeGraphDefault({ ...member.context, knowledgeGraphId: member.graph.id })).status
  ).toBe(403);
  expect(await isDefault(replacement.id)).toBe(false);
  expect(await isDefault(f.graph.id)).toBe(true);

  const response = await setV3KnowledgeGraphDefault({
    ...f.context,
    knowledgeGraphId: replacement.id,
    body: { expectedUpdatedAt: replacement.updatedAt.toISOString() },
  });
  expect(response.status).toBe(200);
  expect((await response.json()).data).toMatchObject({ id: replacement.id, previousDefaultId: f.graph.id });
  expect(await isDefault(replacement.id)).toBe(true);
  expect(await isDefault(f.graph.id)).toBe(false);
  expect(await isDefault(foreign.graph.id)).toBe(true);
});
