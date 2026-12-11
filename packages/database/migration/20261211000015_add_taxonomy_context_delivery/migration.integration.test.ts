import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { getPgConnectionConfig } from "../../src/pg-connection-config";

const connection = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;

describe.runIf(connection)("durable context migration against PostgreSQL", () => {
  const schema = `context_delivery_${randomUUID().replaceAll("-", "")}`;
  const client = new Client(connection ? getPgConnectionConfig(connection) : undefined);
  const migrations: string[] = [];
  let pushedShape: string[] = [];
  const apply = async () => {
    for (const migration of migrations) await client.query(migration);
  };
  const receipts = async () =>
    (
      await client.query<{
        feedbackDirectoryId: string;
        desiredVersion: number;
        desiredGraphRevision: number;
        correlationId: string;
      }>(`SELECT "feedbackDirectoryId","desiredVersion","desiredGraphRevision","correlationId"
    FROM "TaxonomyContextDelivery" ORDER BY "feedbackDirectoryId"`)
    ).rows;

  beforeAll(async () => {
    await client.connect();
    for (const name of [
      "20261211000015_add_taxonomy_context_delivery",
      "20261211000016_enqueue_taxonomy_context_changes",
      "20261211000017_backfill_taxonomy_context_delivery",
    ]) {
      migrations.push(await readFile(path.join(__dirname, "..", name, "migration.sql"), "utf8"));
    }
    // Read-only generation exercises the actual Prisma model, including app-side versus DB defaults.
    const generated = execFileSync(
      "pnpm",
      [
        "exec",
        "prisma",
        "migrate",
        "diff",
        "--from-empty",
        "--to-schema",
        "./schema",
        "--script",
        "--config",
        "./prisma.config.ts",
      ],
      {
        cwd: path.resolve(__dirname, "../.."),
        env: { ...process.env, DATABASE_URL: connection },
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    pushedShape = generated
      .split(";")
      .map((statement) => statement.replaceAll(/^--.*$/gm, "").trim())
      .filter((statement) =>
        /^(?:CREATE TABLE|ALTER TABLE) "(?:TaxonomyContextDelivery|TaxonomyContextDeliveryCursor)"/.test(
          statement
        )
      );
    expect(pushedShape).toHaveLength(3);
  });
  beforeEach(async () => {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE; CREATE SCHEMA "${schema}";
      SET search_path TO "${schema}",public;
      CREATE TABLE "Organization" (id TEXT PRIMARY KEY);
      CREATE TABLE "KnowledgeGraph" (id TEXT PRIMARY KEY,"organizationId" TEXT REFERENCES "Organization" ON DELETE CASCADE,
        revision INTEGER NOT NULL DEFAULT 1,document JSONB NOT NULL DEFAULT '{"schemaVersion":1,"sections":[]}');
      CREATE TABLE "FeedbackDirectory" (id TEXT PRIMARY KEY,"organizationId" TEXT REFERENCES "Organization" ON DELETE CASCADE,
        "knowledgeGraphId" TEXT NOT NULL REFERENCES "KnowledgeGraph" ON DELETE NO ACTION);
      INSERT INTO "Organization" VALUES ('org');
      INSERT INTO "KnowledgeGraph" (id,"organizationId") VALUES ('graph','org');
      INSERT INTO "FeedbackDirectory" VALUES ('before','org','graph');`);
  });
  afterAll(async () => {
    try {
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await client.end();
    }
  });

  test("existing data, rolling writers and graph edits retain exact receipts through rollback and migration retries", async () => {
    await apply();
    const existing = await receipts();
    expect(existing).toHaveLength(1);
    expect(existing[0]).toMatchObject({
      feedbackDirectoryId: "before",
      desiredVersion: 1,
      desiredGraphRevision: 1,
    });
    expect(existing[0].correlationId).toMatch(/^[a-f0-9-]{36}$/);
    await client.query(`INSERT INTO "FeedbackDirectory" VALUES ('after','org','graph');
      UPDATE "FeedbackDirectory" SET "knowledgeGraphId"="knowledgeGraphId";
      UPDATE "KnowledgeGraph" SET revision=2 WHERE id='graph'`);
    const saved = await receipts();
    expect(
      saved.map(({ correlationId, ...receipt }) => ({ ...receipt, hasCorrelation: Boolean(correlationId) }))
    ).toEqual([
      { feedbackDirectoryId: "after", desiredVersion: 2, desiredGraphRevision: 2, hasCorrelation: true },
      { feedbackDirectoryId: "before", desiredVersion: 2, desiredGraphRevision: 2, hasCorrelation: true },
    ]);
    await client.query(`BEGIN; UPDATE "KnowledgeGraph" SET revision=3 WHERE id='graph'; ROLLBACK;`);
    await apply();
    await apply();
    expect(await receipts()).toEqual(saved);
  });

  test("the Prisma-generated shape supports SQL producers and converges without losing database guards", async () => {
    for (const statement of pushedShape) await client.query(statement);
    // A db:push must retain a server-side correlation default: these writes never pass through Prisma.
    await client.query(`INSERT INTO "TaxonomyContextDelivery" ("feedbackDirectoryId","desiredGraphId","desiredGraphRevision")
      VALUES ('before','graph',1)`);
    const saved = await receipts();
    expect(saved[0].correlationId).toMatch(/^[a-f0-9-]{36}$/);
    await apply();
    await apply();
    expect(await receipts()).toEqual(saved);
    const checks = await client.query<{ checks: number }>(`SELECT count(*)::int AS checks FROM pg_constraint
      WHERE conrelid='"TaxonomyContextDelivery"'::regclass AND contype='c' AND convalidated`);
    expect(checks.rows).toEqual([{ checks: 4 }]);
    await expect(
      client.query(`UPDATE "TaxonomyContextDelivery" SET "appliedVersion"=2`)
    ).rejects.toMatchObject({ code: "23514" });
    await expect(client.query(`UPDATE "TaxonomyContextDelivery" SET attempts=31`)).rejects.toMatchObject({
      code: "23514",
    });
  });

  test("dataset and organization erasure cascade delivery state, while dangling receipts are refused", async () => {
    await apply();
    await expect(
      client.query(`INSERT INTO "TaxonomyContextDelivery" ("feedbackDirectoryId","desiredGraphId","desiredGraphRevision")
      VALUES ('missing','graph',1)`)
    ).rejects.toMatchObject({ code: "23503" });
    await client.query(`DELETE FROM "FeedbackDirectory" WHERE id='before'`);
    expect(await receipts()).toEqual([]);
    await client.query(
      `INSERT INTO "FeedbackDirectory" VALUES ('new','org','graph'); DELETE FROM "Organization" WHERE id='org'`
    );
    expect(await receipts()).toEqual([]);
  });
});
