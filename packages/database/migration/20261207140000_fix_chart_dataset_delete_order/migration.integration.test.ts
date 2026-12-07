import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { getPgConnectionConfig } from "../../src/pg-connection-config";

const connection = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;

describe.runIf(connection)("chart dataset foreign key upgrade against PostgreSQL", () => {
  const schema = `chart_delete_${randomUUID().replaceAll("-", "")}`;
  const client = new Client(connection ? getPgConnectionConfig(connection) : undefined);
  const apply = async () => {
    await client.query(await readFile(path.join(__dirname, "migration.sql"), "utf8"));
    await client.query(
      await readFile(
        path.join(__dirname, "../20261207140001_validate_chart_dataset_foreign_key/migration.sql"),
        "utf8"
      )
    );
  };
  beforeAll(async () => {
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}";
      CREATE TABLE "Organization"(id TEXT PRIMARY KEY);
      CREATE TABLE "FeedbackDirectory"(id TEXT PRIMARY KEY,"organizationId" TEXT REFERENCES "Organization" ON DELETE CASCADE);
      CREATE TABLE "Workspace"(id TEXT PRIMARY KEY,"organizationId" TEXT REFERENCES "Organization" ON DELETE CASCADE);
      CREATE TABLE "Chart"(id TEXT PRIMARY KEY,"workspaceId" TEXT REFERENCES "Workspace" ON DELETE CASCADE,
        "feedbackDirectoryId" TEXT NOT NULL,
        CONSTRAINT "Chart_feedbackDirectoryId_fkey" FOREIGN KEY("feedbackDirectoryId") REFERENCES "FeedbackDirectory"(id)
        ON DELETE RESTRICT ON UPDATE CASCADE);`);
  });
  beforeEach(async () => {
    await client.query(`TRUNCATE "Organization" CASCADE;
      INSERT INTO "Organization" VALUES ('org');
      INSERT INTO "FeedbackDirectory" VALUES ('dataset','org');
      INSERT INTO "Workspace" VALUES ('workspace','org');
      INSERT INTO "Chart" VALUES ('chart','workspace','dataset');`);
  });
  afterAll(async () => {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  });

  test("organization deletion completes when both chart parents cascade in one statement", async () => {
    await apply();
    await client.query(`DELETE FROM "Organization" WHERE id='org'`);
    expect(
      (
        await client.query(`SELECT (SELECT count(*)::int FROM "Organization") AS organizations,
      (SELECT count(*)::int FROM "Workspace") AS workspaces,
      (SELECT count(*)::int FROM "FeedbackDirectory") AS datasets,
      (SELECT count(*)::int FROM "Chart") AS charts`)
      ).rows
    ).toEqual([{ organizations: 0, workspaces: 0, datasets: 0, charts: 0 }]);
  });

  test("direct dataset deletion and invalid new chart references remain refused", async () => {
    await apply();
    await expect(client.query(`DELETE FROM "FeedbackDirectory" WHERE id='dataset'`)).rejects.toMatchObject({
      code: "23503",
      constraint: "Chart_feedbackDirectoryId_fkey",
    });
    await expect(
      client.query(`INSERT INTO "Chart" VALUES ('invalid','workspace','missing')`)
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "Chart_feedbackDirectoryId_fkey",
    });
    expect((await client.query(`SELECT id FROM "Chart"`)).rows).toEqual([{ id: "chart" }]);
  });

  test("converges on an already pushed schema and leaves the constraint validated", async () => {
    await client.query(`ALTER TABLE "Chart" DROP CONSTRAINT "Chart_feedbackDirectoryId_fkey";
      ALTER TABLE "Chart" ADD CONSTRAINT "Chart_feedbackDirectoryId_fkey" FOREIGN KEY("feedbackDirectoryId")
      REFERENCES "FeedbackDirectory"(id) ON DELETE NO ACTION ON UPDATE CASCADE`);
    await apply();
    await apply();
    expect(
      (
        await client.query(`SELECT confdeltype,confupdtype,convalidated,condeferrable,condeferred FROM pg_constraint
      WHERE conrelid='"Chart"'::regclass AND conname='Chart_feedbackDirectoryId_fkey'`)
      ).rows
    ).toEqual([
      { confdeltype: "a", confupdtype: "c", convalidated: true, condeferrable: true, condeferred: true },
    ]);
  });

  test("a transaction cannot commit a dangling chart reference", async () => {
    await apply();
    await client.query("BEGIN");
    try {
      await client.query(`DELETE FROM "FeedbackDirectory" WHERE id='dataset'`);
      await expect(client.query("COMMIT")).rejects.toMatchObject({
        code: "23503",
        constraint: "Chart_feedbackDirectoryId_fkey",
      });
    } finally {
      await client.query("ROLLBACK");
    }
    expect((await client.query(`SELECT id FROM "FeedbackDirectory"`)).rows).toEqual([{ id: "dataset" }]);
    expect((await client.query(`SELECT id FROM "Chart"`)).rows).toEqual([{ id: "chart" }]);
  });
});
