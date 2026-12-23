import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { createKnowledgeGraph, getKnowledgeGraphs } from "@/modules/ee/knowledge-graphs/lib/service";
import { listV3KnowledgeGraphs } from "./operations";

const observed = vi.hoisted(() => ({ roundTrips: 0 }));
// Count calls while delegating every decision to the real, frozen production client.
vi.mock("@/lib/authzed/client", async (original) => {
  const actual = await original<typeof import("@/lib/authzed/client")>();
  return {
    ...actual,
    getAuthzedClient: () => {
      const client = actual.getAuthzedClient();
      return {
        ...client,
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

test("listing many readable Knowledge Graphs uses a bounded number of authorization round trips", async () => {
  const organization = await prisma.organization.create({ data: { name: "Graph list round trips" } });
  const owner = await prisma.user.create({
    data: { name: "Graph owner", email: "graph-list-round-trips@example.com" },
  });
  await prisma.membership.create({
    data: { organizationId: organization.id, userId: owner.id, role: "owner", accepted: true },
  });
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
