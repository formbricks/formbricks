import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { getPgConnectionConfig } from "../../src/pg-connection-config";
import type { PrismaClient } from "../../src/prisma";
import { backfillQuotaScreenedInCount } from "./migration";

/**
 * ENG-7968: `SurveyQuota.screenedInCount` starts at what `handleQuotas`' `groupBy` counts today: the quota's
 * `screenedIn` links whose response counts (the quota counts partial submissions, or the response is finished).
 * The schema step and the backfill on a database shaped like the previous release, each run twice, checked
 * against that same `groupBy`. Opt-in against an isolated database, like the other migration integration
 * tests: each run works in a schema of its own and drops it.
 */
const databaseUrl = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;

const readSql = () =>
  readFile(
    path.resolve(__dirname, "..", "20261214100000_add_quota_screened_in_count", "migration.sql"),
    "utf8"
  );

// The columns the migration and the `groupBy` read, as the previous release has them.
const SCHEMA = `
  CREATE TYPE "ResponseQuotaLinkStatus" AS ENUM ('screenedIn', 'screenedOut');
  CREATE TABLE "Response" ("id" text PRIMARY KEY, "finished" boolean NOT NULL DEFAULT false);
  CREATE TABLE "SurveyQuota" (
    "id" text PRIMARY KEY,
    "updated_at" timestamp(3) NOT NULL DEFAULT '2026-12-01 00:00:00',
    "limit" integer NOT NULL,
    "countPartialSubmissions" boolean NOT NULL DEFAULT false
  );
  CREATE TABLE "ResponseQuotaLink" (
    "responseId" text NOT NULL REFERENCES "Response"("id") ON DELETE CASCADE,
    "quotaId" text NOT NULL REFERENCES "SurveyQuota"("id") ON DELETE CASCADE,
    "status" "ResponseQuotaLinkStatus" NOT NULL,
    PRIMARY KEY ("responseId", "quotaId")
  );
  CREATE INDEX "ResponseQuotaLink_quotaId_status_idx" ON "ResponseQuotaLink"("quotaId", "status");
`;

const SEED = `
  INSERT INTO "Response" ("id", "finished") VALUES
    ('r_done_1', true), ('r_done_2', true), ('r_done_3', true),
    ('r_partial_1', false), ('r_partial_2', false);
  INSERT INTO "SurveyQuota" ("id", "limit", "countPartialSubmissions") VALUES
    ('q_partial', 10, true), ('q_finished', 10, false), ('q_empty', 10, false), ('q_only_partial', 10, false);
  INSERT INTO "ResponseQuotaLink" ("responseId", "quotaId", "status") VALUES
    -- Counts partial submissions: both finished and unfinished screened-in responses count, screened-out ones don't.
    ('r_done_1', 'q_partial', 'screenedIn'), ('r_done_2', 'q_partial', 'screenedIn'),
    ('r_partial_1', 'q_partial', 'screenedIn'), ('r_done_3', 'q_partial', 'screenedOut'),
    ('r_partial_2', 'q_partial', 'screenedOut'),
    -- Finished only: an unfinished screened-in response doesn't count yet.
    ('r_done_1', 'q_finished', 'screenedIn'), ('r_partial_1', 'q_finished', 'screenedIn'),
    ('r_partial_2', 'q_finished', 'screenedIn'), ('r_done_2', 'q_finished', 'screenedOut'),
    -- Only unfinished screened-in responses on a finished-only quota: nothing counts.
    ('r_partial_1', 'q_only_partial', 'screenedIn');
`;

/**
 * Gives each `describe` a schema of its own with the previous release's tables and the seed. `migrated` runs the
 * schema step in setup, so the backfill tests don't depend on the schema-step test, and each runs alone with `-t`.
 */
const useSeededSchema = ({ migrated }: { migrated: boolean }) => {
  const schema = `quota_count_${randomUUID().replaceAll("-", "")}`;
  const client = new Client(databaseUrl ? getPgConnectionConfig(databaseUrl) : undefined);
  const db = { client } as { client: Client; prisma: PrismaClient };

  beforeAll(async () => {
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    await client.query(SCHEMA);
    await client.query(SEED);
    if (migrated) await client.query(await readSql());
    const url = new URL(databaseUrl!);
    url.searchParams.set("schema", schema);
    url.searchParams.set("options", `-c search_path=${schema}`);
    const [{ PrismaClient }, { createPrismaPgAdapter }] = await Promise.all([
      import("../../src/prisma"),
      import("../../src/prisma-adapter"),
    ]);
    db.prisma = new PrismaClient({ adapter: createPrismaPgAdapter(url.toString()).adapter });
  });

  // Setup can fail before `db.prisma` is assigned; the schema and the client still get cleaned up.
  afterAll(async () => {
    try {
      await (db as { prisma?: PrismaClient }).prisma?.$disconnect();
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await client.end();
    }
  });

  const counts = async () =>
    Object.fromEntries(
      (
        await client.query<{ id: string; screenedInCount: number }>(
          `SELECT "id", "screenedInCount" FROM "SurveyQuota" ORDER BY "id"`
        )
      ).rows.map(({ id, screenedInCount }) => [id, screenedInCount])
    );

  return { db, counts };
};

describe.runIf(databaseUrl)("quota screened-in count schema step against PostgreSQL", () => {
  const { db, counts } = useSeededSchema({ migrated: false });

  test("the schema step applies twice and starts every quota at 0", async () => {
    const sql = await readSql();
    await db.client.query(sql);
    await db.client.query(sql);

    expect(await counts()).toEqual({ q_empty: 0, q_finished: 0, q_only_partial: 0, q_partial: 0 });
  });
});

describe.runIf(databaseUrl)("quota screened-in count backfill against PostgreSQL", () => {
  const { db, counts } = useSeededSchema({ migrated: true });

  // The count `handleQuotas` (apps/web/modules/ee/quotas/lib/utils.ts) takes today, without the response
  // being evaluated, which it leaves out.
  const groupByCounts = async () => {
    const quotaIds = Object.keys(await counts());
    const rows = await db.prisma.responseQuotaLink.groupBy({
      by: ["quotaId"],
      where: {
        quotaId: { in: quotaIds },
        status: "screenedIn",
        OR: [{ quota: { countPartialSubmissions: true } }, { response: { finished: true } }],
      },
      _count: { responseId: true },
    });
    const byQuota = new Map(rows.map((row) => [row.quotaId, row._count.responseId]));
    return Object.fromEntries(quotaIds.map((id) => [id, byQuota.get(id) ?? 0]));
  };

  const runBackfill = () =>
    db.prisma.$transaction((tx) => backfillQuotaScreenedInCount.run!({ prisma: db.prisma, tx }), {
      timeout: 60_000,
    });

  test("the backfill gives every quota the count the groupBy takes", async () => {
    await runBackfill();

    expect(await counts()).toEqual({ q_empty: 0, q_finished: 1, q_only_partial: 0, q_partial: 3 });
    expect(await counts()).toEqual(await groupByCounts());
    // A data backfill, not an edit: the quotas' `updatedAt` is untouched.
    const { rows } = await db.client.query(
      `SELECT "id" FROM "SurveyQuota" WHERE "updated_at" <> '2026-12-01 00:00:00'::timestamp(3)`
    );
    expect(rows).toEqual([]);
  });

  test("running it again recounts: links written since and a drifted count both converge on the groupBy", async () => {
    // An old pod writes a link without the counter during the rolling upgrade, and a count went stale.
    await db.client.query(
      `INSERT INTO "ResponseQuotaLink" ("responseId", "quotaId", "status") VALUES ('r_done_3', 'q_finished', 'screenedIn')`
    );
    await db.client.query(`UPDATE "SurveyQuota" SET "screenedInCount" = 7 WHERE "id" = 'q_empty'`);

    await runBackfill();

    expect(await counts()).toEqual({ q_empty: 0, q_finished: 2, q_only_partial: 0, q_partial: 3 });
    expect(await counts()).toEqual(await groupByCounts());
  });
});
