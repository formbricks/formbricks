import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { setMcpKnowledgeGraphAccess } from "@/modules/ee/knowledge-graphs/lib/credential-access";
import { getKnowledgeGraphs } from "@/modules/ee/knowledge-graphs/lib/service";
import { getAuthzedClient } from "./client";
import { reconcileKnowledgeGraphMcpRelationships } from "./knowledge-graph-mcp";
import { drainAuthzedOutbox } from "./outbox-processor";

vi.mock("./knowledge-graph-credential-timeouts", () => ({
  KNOWLEDGE_GRAPH_CREDENTIAL_PROJECTION_TIMEOUT_MS: 3_000,
  KNOWLEDGE_GRAPH_CREDENTIAL_WRITE_MARGIN_MS: 1_000,
  KNOWLEDGE_GRAPH_CREDENTIAL_SAVE_TIMEOUT_MS: 15_000,
}));

const writes = vi.hoisted(() => ({
  holdNext: null as { sent: () => void; release: Promise<void> } | null,
}));
vi.mock("./client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./client")>();
  return {
    ...actual,
    getAuthzedClient: () => {
      const client = actual.getAuthzedClient();
      return {
        ...client,
        writeRelationships: async (...args: Parameters<typeof client.writeRelationships>) => {
          const hold = writes.holdNext;
          writes.holdNext = null;
          if (hold) {
            hold.sent();
            await hold.release;
          }
          return client.writeRelationships(...args);
        },
      };
    },
  };
});

beforeEach(async () => {
  await resetDb();
  writes.holdNext = null;
  await synchronizeAuthzedIntegrationFixture();
});

test("an OAuth graph write delayed beyond its connection lock cannot restore revoked reach", async () => {
  const organization = await prisma.organization.create({ data: { name: "Graph grant deadline" } });
  const [graph] = await getKnowledgeGraphs(organization.id);
  const user = await prisma.user.create({ data: { name: "Issuer", email: "fence-issuer@example.com" } });
  const client = await prisma.oauthClient.create({ data: { clientId: "fence-client", redirectUris: [] } });
  const grant = await prisma.mcpGrant.create({ data: { userId: user.id, clientId: client.clientId } });
  const saved = await setMcpKnowledgeGraphAccess(organization.id, user.id, grant.id, {
    expectedUpdatedAt: null,
    grants: [{ graphId: graph.id, permission: "manage" }],
  });
  expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0 });
  const subject = { objectType: "mcp_grant", objectId: grant.id } as const;
  const resource = { objectType: "knowledge_graph", objectId: graph.id } as const;
  const reaches = async (permission: string) =>
    (await getAuthzedClient().checkPermission({ subject, resource, permission })).allowed;
  expect(await reaches("mcp_manage")).toBe(true);
  // A missing edge makes the next source repair attempt a real widening write.
  await getAuthzedClient().deleteRelationships({
    resourceType: "knowledge_graph",
    resourceId: graph.id,
    relation: "mcp_manager",
    subject,
  });
  let release!: () => void;
  let sent!: () => void;
  const reachedWrite = new Promise<void>((resolve) => (sent = resolve));
  writes.holdNext = { sent, release: new Promise<void>((resolve) => (release = resolve)) };
  const repair = reconcileKnowledgeGraphMcpRelationships({ grantIds: [grant.id] });
  await Promise.race([
    reachedWrite,
    repair.then(() => {
      throw new Error("Repair settled before its write was held");
    }),
  ]);
  try {
    // This save waits for the real shared lock to expire, then commits the narrower source.
    await setMcpKnowledgeGraphAccess(organization.id, user.id, grant.id, {
      expectedUpdatedAt: saved.updatedAt?.toISOString() ?? null,
      grants: [{ graphId: graph.id, permission: "read" }],
    });
    expect(await reaches("mcp_manage")).toBe(false);
  } finally {
    release();
    await expect(repair).resolves.toMatchObject({ status: "failed" });
  }
  expect(await reaches("mcp_manage")).toBe(false);
  expect(await reaches("mcp_read")).toBe(true);
});

// Every retained fixture stays below the operator prune cap, including the 251-grant historical case.
afterAll(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});
