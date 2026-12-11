import { beforeEach, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { can } from "@/lib/authorization";
import { setApiKeyKnowledgeGraphAccess } from "@/modules/ee/knowledge-graphs/lib/credential-access";
import { getKnowledgeGraphs } from "@/modules/ee/knowledge-graphs/lib/service";
import { getAuthzedClient } from "./client";
import { reconcileKnowledgeGraphApiKeyRelationships } from "./knowledge-graph-api-key";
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
});

test("a graph grant write delayed beyond its PostgreSQL lock cannot restore revoked management", async () => {
  const organization = await prisma.organization.create({ data: { name: "Graph grant deadline" } });
  const [graph] = await getKnowledgeGraphs(organization.id);
  const key = await prisma.apiKey.create({
    data: { organizationId: organization.id, label: "Fence", hashedKey: "synthetic-graph-fence" },
  });
  const saved = await setApiKeyKnowledgeGraphAccess(organization.id, key.id, {
    expectedUpdatedAt: null,
    grants: [{ graphId: graph.id, permission: "manage" }],
  });
  expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0 });
  const actor = { type: "apiKey", id: key.id } as const;
  const resource = { type: "knowledgeGraph", id: graph.id } as const;
  expect(await can(actor, "knowledgeGraph.manage", resource)).toBe(true);
  // A missing edge makes the next source repair attempt a real widening write.
  await getAuthzedClient().deleteRelationships({
    resourceType: "knowledge_graph",
    resourceId: graph.id,
    relation: "api_key_manager",
    subject: { objectType: "api_key", objectId: key.id },
  });
  let release!: () => void;
  let sent!: () => void;
  const reachedWrite = new Promise<void>((resolve) => (sent = resolve));
  writes.holdNext = { sent, release: new Promise<void>((resolve) => (release = resolve)) };
  const repair = reconcileKnowledgeGraphApiKeyRelationships({ apiKeyIds: [key.id] });
  await Promise.race([
    reachedWrite,
    repair.then(() => {
      throw new Error("Repair settled before its write was held");
    }),
  ]);
  try {
    // This save waits for the real shared lock to expire, then commits the narrower source.
    await setApiKeyKnowledgeGraphAccess(organization.id, key.id, {
      expectedUpdatedAt: saved.updatedAt?.toISOString() ?? null,
      grants: [{ graphId: graph.id, permission: "read" }],
    });
    expect(await can(actor, "knowledgeGraph.manage", resource)).toBe(false);
  } finally {
    release();
    await expect(repair).resolves.toMatchObject({ status: "failed" });
  }
  expect(await can(actor, "knowledgeGraph.manage", resource)).toBe(false);
  expect(await can(actor, "knowledgeGraph.read", resource)).toBe(true);
});
