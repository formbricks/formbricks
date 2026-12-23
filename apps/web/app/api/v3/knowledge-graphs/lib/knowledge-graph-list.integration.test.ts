import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { filterReadableKnowledgeGraphIds } from "@/lib/authorization/knowledge-graph-list";
import { getAuthzedClient } from "@/lib/authzed/client";
import { drainAuthzedOutbox } from "@/lib/authzed/outbox-processor";
import { createKnowledgeGraph, getKnowledgeGraphs } from "@/modules/ee/knowledge-graphs/lib/service";
import { listV3KnowledgeGraphs } from "./operations";

const observed = vi.hoisted(() => ({
  roundTrips: 0,
  beforeWrite: vi.fn<() => Promise<void>>(),
}));
// Count calls while delegating every decision to the real, frozen production client.
vi.mock("@/lib/authzed/client", async (original) => {
  const actual = await original<typeof import("@/lib/authzed/client")>();
  return {
    ...actual,
    getAuthzedClient: () => {
      const client = actual.getAuthzedClient();
      return {
        ...client,
        writeRelationships: async (...input: Parameters<typeof client.writeRelationships>) => {
          await observed.beforeWrite();
          return client.writeRelationships(...input);
        },
        checkPermission: (...input: Parameters<typeof client.checkPermission>) => {
          observed.roundTrips++;
          return client.checkPermission(...input);
        },
        checkPermissionBatch: (...input: Parameters<typeof client.checkPermissionBatch>) => {
          observed.roundTrips++;
          return client.checkPermissionBatch(...input);
        },
      };
    },
  };
});

vi.mock("@/modules/ee/license-check/lib/license", () => ({
  getEnterpriseLicense: () =>
    Promise.resolve({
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

const seedOwner = async () => {
  const organization = await prisma.organization.create({ data: { name: "Graph list round trips" } });
  const owner = await prisma.user.create({
    data: { name: "Graph owner", email: "graph-list-round-trips@example.com" },
  });
  await prisma.membership.create({
    data: { organizationId: organization.id, userId: owner.id, role: "owner", accepted: true },
  });
  return { organization, owner };
};

test("a new Knowledge Graph stays readable while the outbox replays its creation", async () => {
  const { organization, owner } = await seedOwner();
  await synchronizeAuthzedIntegrationFixture();
  const [defaultGraph] = await getKnowledgeGraphs(organization.id);
  const graph = await createKnowledgeGraph(organization.id, {
    name: "Support business context",
    idempotencyKey: crypto.randomUUID(),
  });

  // The list has authorized the organization. Run its per-graph check during replay, just before
  // SpiceDB receives the write, so a delete followed by a separate touch cannot hide in a fast run.
  const ids = [defaultGraph.id, graph.id];
  const readable = () =>
    filterReadableKnowledgeGraphIds({ type: "user", id: owner.id }, organization.id, ids);
  await expect(readable()).resolves.toEqual(new Set(ids));
  let canList: boolean | undefined;
  let duringReplay: ReadonlySet<string> | undefined;
  observed.beforeWrite.mockImplementationOnce(async () => {
    duringReplay = await readable();
    canList = (
      await getAuthzedClient().checkPermission({
        permission: "read",
        resource: { objectType: "knowledge_graph_organization", objectId: organization.id },
        subject: { objectType: "user", objectId: owner.id },
      })
    ).allowed;
  });
  await expect(drainAuthzedOutbox()).resolves.toMatchObject({ status: "drained", failed: 0 });
  expect(duringReplay).toEqual(new Set(ids));
  expect(canList).toBe(true);
});

test("replay removes stale organization access to both the graph and its list", async () => {
  const { organization, owner } = await seedOwner();
  const other = await prisma.organization.create({ data: { name: "Other organization" } });
  await synchronizeAuthzedIntegrationFixture();
  const graph = await createKnowledgeGraph(other.id, {
    name: "Other context",
    idempotencyKey: crypto.randomUUID(),
  });
  const resources = [
    { objectType: "knowledge_graph", objectId: graph.id },
    { objectType: "knowledge_graph_organization", objectId: other.id },
  ];
  const client = getAuthzedClient();
  const access = () =>
    client.checkPermissionBatch(
      resources.map((resource) => ({
        permission: "read",
        resource,
        subject: { objectType: "user", objectId: owner.id },
      }))
    );
  await client.writeRelationships(
    resources.map((resource) => ({
      operation: "touch",
      relationship: {
        relation: "organization",
        resource,
        subject: { objectType: "organization", objectId: organization.id },
      },
    }))
  );
  await expect(access()).resolves.toEqual([true, true]);
  await expect(drainAuthzedOutbox()).resolves.toMatchObject({ status: "drained", failed: 0 });
  await expect(access()).resolves.toEqual([false, false]);
});

test("listing many readable Knowledge Graphs uses a bounded number of authorization round trips", async () => {
  const { organization, owner } = await seedOwner();
  await getKnowledgeGraphs(organization.id);
  for (let index = 0; index < 25; index++)
    await createKnowledgeGraph(organization.id, {
      name: `Context ${index}`,
      idempotencyKey: crypto.randomUUID(),
    });
  await synchronizeAuthzedIntegrationFixture();
  // Observe real transport calls, with the database and SpiceDB still serving every decision.
  observed.roundTrips = 0;
  const response = await listV3KnowledgeGraphs({
    authentication: { user: { id: owner.id }, expires: "2099-01-01T00:00:00.000Z" },
    organizationId: organization.id,
    requestId: "native-graph-list-bulk",
  });
  expect(response.status).toBe(200);
  expect((await response.json()).data).toHaveLength(26);
  expect(observed.roundTrips).toBeLessThanOrEqual(2);
});
