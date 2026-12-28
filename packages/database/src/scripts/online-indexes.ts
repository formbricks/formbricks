import { setTimeout as delay } from "node:timers/promises";
import { Client } from "pg";
import { getPgConnectionConfig } from "../pg-connection-config";

export type OnlineIndex = Readonly<{
  name: string;
  table: string;
  columns: readonly string[];
  unique?: boolean;
  predicate?: string;
}>;

// Every entry is built by `ensureOnlineIndexes` after the last migration has run. Tests that call it on a
// fixture schema (online-upgrade.integration.test.ts, the contact-directory migration test) create the
// columns this list reads: a new entry adds its columns there too.
export const ONLINE_INDEXES: readonly OnlineIndex[] = [
  {
    name: "Workspace_knowledgeGraphId_organizationId_idx",
    table: "Workspace",
    columns: ["knowledgeGraphId", "organizationId"],
  },
  {
    name: "FeedbackDirectory_knowledgeGraphId_organizationId_idx",
    table: "FeedbackDirectory",
    columns: ["knowledgeGraphId", "organizationId"],
  },
  { name: "Response_created_at_id_idx", table: "Response", columns: ["created_at", "id"] },
  {
    name: "Response_surveyId_created_at_id_idx",
    table: "Response",
    columns: ["surveyId", "created_at", "id"],
  },
  {
    name: "Response_contactId_created_at_id_idx",
    table: "Response",
    columns: ["contactId", "created_at", "id"],
  },
  { name: "User_isBootstrapAdmin_key", table: "User", columns: ["isBootstrapAdmin"], unique: true },
  { name: "Survey_workspaceId_ownerId_idx", table: "Survey", columns: ["workspaceId", "ownerId"] },
  {
    name: "Survey_visibility_pending_idx",
    table: "Survey",
    columns: ["workspaceId"],
    predicate: "visibilityPending",
  },
  // Contact directories (ENG-7491): built after the backfill has filled `directoryId`, which also keeps
  // the backfill's own writes free of index upkeep.
  { name: "Contact_directoryId_idx", table: "Contact", columns: ["directoryId"] },
  {
    name: "ContactAttributeKey_directoryId_key_key",
    table: "ContactAttributeKey",
    columns: ["directoryId", "key"],
    unique: true,
  },
  {
    name: "Segment_directoryId_title_key",
    table: "Segment",
    columns: ["directoryId", "title"],
    unique: true,
  },
  { name: "Workspace_contactDirectoryId_idx", table: "Workspace", columns: ["contactDirectoryId"] },
  // Brand kits (ENG-7660): built after the backfill has filled `brandKitId`.
  { name: "Survey_brandKitId_idx", table: "Survey", columns: ["brandKitId"] },
  { name: "Workspace_defaultBrandKitId_idx", table: "Workspace", columns: ["defaultBrandKitId"] },
  // Survey invites (ENG-7789, ADR 0094): built concurrently by its own migration,
  // 20261209120002_add_response_invite_id_unique_index. Listed so an interrupted build, which leaves an
  // INVALID index that the migration's `IF NOT EXISTS` would skip on a retry, is rebuilt here.
  { name: "Response_inviteId_key", table: "Response", columns: ["inviteId"], unique: true },
  // Hot query shapes (ENG-3786): built concurrently by their own migrations,
  // 20261210150000_add_survey_follow_up_survey_id_index and 20261210150001_add_display_survey_id_created_at_index.
  // Listed for the same reason as the invite index: an interrupted build is rebuilt here.
  { name: "SurveyFollowUp_surveyId_idx", table: "SurveyFollowUp", columns: ["surveyId"] },
  { name: "Display_surveyId_created_at_idx", table: "Display", columns: ["surveyId", "created_at"] },
  // The contacts list's keyset order (ENG-7952): built concurrently by its own migration,
  // 20261212200000_add_contact_directory_id_created_at_id_index. Listed for the same reason as the invite index.
  {
    name: "Contact_directoryId_created_at_id_idx",
    table: "Contact",
    columns: ["directoryId", "created_at", "id"],
  },
  // Distributions (ENG-8344): the numbers per distribution, and its foreign keys' deletes. Built after the
  // backfill (20261222120003_backfill_distribution_ids) has filled `distributionId`.
  {
    name: "Response_distributionId_created_at_idx",
    table: "Response",
    columns: ["distributionId", "created_at"],
  },
  {
    name: "Display_distributionId_created_at_idx",
    table: "Display",
    columns: ["distributionId", "created_at"],
  },
  {
    name: "SurveyInvite_distributionId_created_at_id_idx",
    table: "SurveyInvite",
    columns: ["distributionId", "created_at", "id"],
  },
  // A Link's invites by status (ENG-8346, ADR 0115). Built after 20261222120005_backfill_survey_invites has
  // written every invite's status.
  {
    name: "SurveyInvite_distributionId_status_created_at_id_idx",
    table: "SurveyInvite",
    columns: ["distributionId", "status", "created_at", "id"],
  },
];

const quote = (identifier: string): string => `"${identifier.replaceAll('"', '""')}"`;

/** Shadow databases have no live traffic and Prisma replays a migration as one transaction. */
export const createOnlineIndexSql = (index: OnlineIndex, mode: "online" | "shadow"): string => {
  const where = index.predicate ? ` WHERE ${quote(index.predicate)}` : "";
  return `CREATE ${index.unique ? "UNIQUE " : ""}INDEX ${mode === "online" ? "CONCURRENTLY" : "IF NOT EXISTS"} ${quote(index.name)} ON ${quote(index.table)} (${index.columns.map(quote).join(", ")})${where}`;
};

const readIndex = async (client: Client, index: OnlineIndex) => {
  const { rows } = await client.query<{
    valid: boolean;
    simple: boolean;
    unique: boolean;
    table: string;
    columns: string[];
    predicate: string | null;
  }>(
    `
    SELECT x.indisvalid AS valid, x.indisunique AS unique, t.relname AS table,
      (x.indexprs IS NULL AND x.indnkeyatts = x.indnatts AND NOT COALESCE((to_jsonb(x)->>'indnullsnotdistinct')::boolean, false)
       AND am.amname = 'btree' AND NOT EXISTS (SELECT 1 FROM unnest(x.indoption) AS opt WHERE opt <> 0)) AS simple,
      ARRAY(SELECT a.attname::text FROM unnest(x.indkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum ORDER BY ord) AS columns,
      pg_get_expr(x.indpred, x.indrelid) AS predicate
    FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid
    JOIN pg_class t ON t.oid = x.indrelid
    JOIN pg_am am ON am.oid = i.relam
    WHERE i.relnamespace = current_schema()::regnamespace AND i.relname = $1`,
    [index.name]
  );
  const row = rows.length > 0 ? rows[0] : undefined;
  if (
    row &&
    (!row.simple ||
      row.table !== index.table ||
      row.unique !== !!index.unique ||
      JSON.stringify(row.columns) !== JSON.stringify(index.columns) ||
      (row.predicate?.replaceAll('"', "") ?? null) !== (index.predicate ?? null))
  ) {
    throw new Error(`Unexpected definition for upgrade index ${index.name}`);
  }
  return row;
};

/** Autocommit statements on one connection: never CREATE/DROP CONCURRENTLY inside a transaction. */
export const ensureOnlineIndexes = async (
  databaseUrl: string,
  indexes: readonly OnlineIndex[] = ONLINE_INDEXES
): Promise<void> => {
  const client = new Client({ ...getPgConnectionConfig(databaseUrl), connectionTimeoutMillis: 10_000 });
  try {
    await client.connect();
    // Concurrent builds also wait for older writers and snapshots. A short DDL lock timeout
    // would cancel a healthy online build (ENG-3701); this dedicated connection is closed below.
    await client.query("SET lock_timeout = 0");
    // Serialize inspection, repair and construction on the same session. An invalid index can
    // belong to an active concurrent build until that build commits its validation phase.
    // A blocking advisory-lock query holds a snapshot: CREATE INDEX CONCURRENTLY can wait
    // for that snapshot, deadlocking with the lock waiter. Poll without an open transaction.
    const deadline = Date.now() + 3_600_000;
    for (;;) {
      const { rows } = await client.query<{ acquired: boolean }>(
        "SELECT pg_try_advisory_lock(hashtext('formbricks-online-indexes')) AS acquired"
      );
      if (rows[0]?.acquired) break;
      if (Date.now() >= deadline) throw new Error("Timed out waiting for the online index builder");
      await delay(250);
    }
    for (const index of indexes) {
      const existing = await readIndex(client, index);
      if (existing?.valid) continue;
      if (existing) await client.query(`DROP INDEX CONCURRENTLY ${quote(index.name)}`);
      await client.query(createOnlineIndexSql(index, "online"));
      if (!(await readIndex(client, index))?.valid)
        throw new Error(`Upgrade index is not valid: ${index.name}`);
    }
  } finally {
    // Closing the session releases its lock even when the connection or a build failed.
    await client.end();
  }
};
