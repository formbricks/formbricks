import { randomUUID } from "node:crypto";
import { PrismaClient } from "@formbricks/database/prisma";
import { createPrismaPgAdapter } from "@formbricks/database/prisma-adapter";

/**
 * Feedback records seeded straight into Formbricks Hub, for journeys that need chart data. CI starts
 * neither Hub nor Cube. Journeys check the services they use and skip without
 * them — the same way storage-dependent specs skip without configured file storage.
 */

export interface HubRecord {
  tenant_id: string;
  submission_id: string;
  source_type: string;
  source_id?: string;
  source_name?: string;
  field_id: string;
  field_type: "text" | "categorical" | "nps" | "csat" | "ces" | "rating" | "number" | "boolean" | "date";
  field_label?: string;
  value_text?: string;
  value_number?: number;
  value_id?: string;
  collected_at?: string;
  metadata?: Record<string, unknown>;
}

const hubUrl = (): string | undefined => process.env.HUB_API_URL?.replace(/\/$/, "");
const cubeUrl = (): string | undefined => process.env.CUBEJS_API_URL?.replace(/\/$/, "");

const hubHeaders = (): Record<string, string> => ({
  "content-type": "application/json",
  authorization: `Bearer ${(process.env.HUB_API_KEY ?? "").replace(/^"|"$/g, "")}`,
});

const answers = async (url: string): Promise<boolean> => {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
    return response.ok;
  } catch {
    return false;
  }
};

/** Topics needs Hub, without the Cube dependency used by charts. */
export const isHubReachable = async (): Promise<boolean> => {
  const hub = hubUrl();
  return hub ? answers(`${hub}/health`) : false;
};

/** Both services this app's charts read through are up: Hub stores the records, Cube queries them. */
export const isHubAndCubeReachable = async (): Promise<boolean> => {
  const hub = hubUrl();
  const cube = cubeUrl();
  if (!hub || !cube) return false;
  const [hubUp, cubeUp] = await Promise.all([answers(`${hub}/health`), answers(`${cube}/readyz`)]);
  return hubUp && cubeUp;
};

/** Create records through Hub's public API, a bounded number at a time. */
export const createHubRecords = async (records: readonly HubRecord[], concurrency = 24): Promise<void> => {
  const hub = hubUrl();
  if (!hub) throw new Error("HUB_API_URL is not set");
  let next = 0;
  const worker = async () => {
    while (next < records.length) {
      const record = records[next++];
      const response = await fetch(`${hub}/v1/feedback-records`, {
        method: "POST",
        headers: hubHeaders(),
        body: JSON.stringify(record),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        throw new Error(`Hub refused a record (${response.status}): ${await response.text()}`);
      }
      await response.arrayBuffer();
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, records.length) }, worker));
};

/** Remove every record of a Feedback Dataset (Hub tenant). */
export const deleteHubTenant = async (tenantId: string): Promise<void> => {
  const hub = hubUrl();
  if (!hub) return;
  const response = await fetch(`${hub}/v1/tenants/${encodeURIComponent(tenantId)}/feedback-records`, {
    method: "DELETE",
    headers: hubHeaders(),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("Hub refused synthetic tenant cleanup: " + response.status);
  await response.arrayBuffer();
};

/**
 * Hub's own database, on the server this app's is on: the host in `HUB_DATABASE_URL` is the one Hub sees
 * from inside Docker.
 */
const hubDatabase = (): PrismaClient => {
  const url = new URL(process.env.DATABASE_URL ?? "");
  url.pathname = process.env.HUB_DATABASE_URL ? new URL(process.env.HUB_DATABASE_URL).pathname : "/hub";
  return new PrismaClient({ adapter: createPrismaPgAdapter(url.toString()).adapter });
};

/**
 * Gives the open-text records of a Feedback Dataset their Topics without an AI model: writes the taxonomy
 * run Hub would have written, as `docker/cube-image/smoke-test-topics.mjs` does. Each Topic is a branch
 * without Subtopics. Goes with `deleteHubTopics`.
 */
export const createHubTopics = async (
  tenantId: string,
  submissionsByTopic: Readonly<Record<string, readonly string[]>>
): Promise<void> => {
  const hub = hubDatabase();
  const run = randomUUID();
  const root = randomUUID();
  try {
    await hub.$transaction(async (tx) => {
      await tx.$executeRaw`INSERT INTO taxonomy_runs (id, tenant_id, scope_type, source_type, source_id, field_id, status) VALUES (${run}::uuid, ${tenantId}, 'directory', '', '', '', 'succeeded')`;
      await tx.$executeRaw`INSERT INTO taxonomy_nodes (id, run_id, node_type, label, level) VALUES (${root}::uuid, ${run}::uuid, 'root', 'Feedback', 0)`;
      for (const [key, [topic, submissions]] of Object.entries(submissionsByTopic).entries()) {
        const cluster = randomUUID();
        await tx.$executeRaw`INSERT INTO taxonomy_clusters (id, run_id, cluster_key, size, is_outlier, label) VALUES (${cluster}::uuid, ${run}::uuid, ${key}, ${submissions.length}, false, ${topic})`;
        await tx.$executeRaw`INSERT INTO taxonomy_nodes (id, run_id, parent_id, cluster_id, node_type, label, level) VALUES (${randomUUID()}::uuid, ${run}::uuid, ${root}::uuid, ${cluster}::uuid, 'leaf', ${topic}, 1)`;
        await tx.$executeRaw`INSERT INTO taxonomy_cluster_memberships (run_id, tenant_id, cluster_id, feedback_record_id) SELECT ${run}::uuid, tenant_id, ${cluster}::uuid, id FROM feedback_records WHERE tenant_id = ${tenantId} AND field_type = 'text' AND submission_id = ANY(${[...submissions]}::text[])`;
      }
      await tx.$executeRaw`INSERT INTO taxonomy_active_runs (tenant_id, scope_type, source_type, source_id, field_id, run_id) VALUES (${tenantId}, 'directory', '', '', '', ${run}::uuid)`;
    });
  } finally {
    await hub.$disconnect();
  }
};

/** Removes the runs `createHubTopics` wrote for a dataset, and with them its Topics. */
export const deleteHubTopics = async (tenantId: string): Promise<void> => {
  const hub = hubDatabase();
  try {
    await hub.$executeRaw`DELETE FROM taxonomy_active_runs WHERE tenant_id = ${tenantId}`;
    await hub.$executeRaw`DELETE FROM taxonomy_runs WHERE tenant_id = ${tenantId}`;
  } finally {
    await hub.$disconnect();
  }
};

/**
 * One comment per sentiment, so that a filter's list offers each: with a Hub it greys the values no record
 * has. Hub's API takes no sentiment, so it is written as Hub's enrichment would. Does nothing without a Hub.
 */
export const seedSentiments = async (
  tenantId: string,
  sentiments: readonly ("positive" | "negative")[]
): Promise<void> => {
  if (!(await isHubAndCubeReachable())) return;
  await createHubRecords(
    sentiments.map((sentiment) => ({
      tenant_id: tenantId,
      submission_id: `response-${sentiment}`,
      source_type: "survey",
      collected_at: "2026-10-01T10:00:00.000Z",
      field_id: "comment",
      field_type: "text",
      value_text: `A ${sentiment} comment`,
    }))
  );
  const hub = hubDatabase();
  try {
    for (const sentiment of sentiments) {
      const submissionId = `response-${sentiment}`;
      await hub.$executeRaw`UPDATE feedback_records SET sentiment = ${sentiment}, sentiment_score = ${sentiment === "positive" ? 0.6 : -0.6} WHERE tenant_id = ${tenantId} AND submission_id = ${submissionId}`;
    }
  } finally {
    await hub.$disconnect();
  }
};
