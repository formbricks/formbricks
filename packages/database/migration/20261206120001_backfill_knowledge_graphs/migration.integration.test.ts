import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { getPgConnectionConfig } from "../../src/pg-connection-config";
import type { PrismaClient } from "../../src/prisma";
import { backfillKnowledgeGraphs } from "./migration";

type GraphRow = {
  id: string;
  organizationId: string;
  revision: number;
  document: { schemaVersion: number; sections: unknown[] };
};

const databaseUrl = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;
const migrationDir = path.resolve(__dirname, "..");
const readSql = (name: string) => readFile(path.join(migrationDir, name, "migration.sql"), "utf8");

describe.runIf(databaseUrl)("Knowledge Graph rolling migration against PostgreSQL", () => {
  const schema = `knowledge_graphs_${randomUUID().replaceAll("-", "")}`;
  const client = new Client(databaseUrl ? getPgConnectionConfig(databaseUrl) : undefined);
  let prisma: PrismaClient | undefined;

  beforeAll(async () => {
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    await client.query(`
      CREATE TABLE "Organization" ("id" TEXT PRIMARY KEY);
      CREATE TABLE "Workspace" ("id" TEXT PRIMARY KEY, "organizationId" TEXT NOT NULL REFERENCES "Organization" ("id") ON DELETE CASCADE);
      CREATE TABLE "FeedbackDirectory" ("id" TEXT PRIMARY KEY, "organizationId" TEXT NOT NULL REFERENCES "Organization" ("id") ON DELETE CASCADE);
      CREATE TABLE "FeedbackDirectoryWorkspace" (
        "workspaceId" TEXT REFERENCES "Workspace" ("id") ON DELETE CASCADE,
        "feedbackDirectoryId" TEXT REFERENCES "FeedbackDirectory" ("id") ON DELETE CASCADE,
        PRIMARY KEY ("workspaceId", "feedbackDirectoryId")
      );
      INSERT INTO "Organization" VALUES ('org_a'), ('org_b');
      INSERT INTO "Workspace" SELECT 'workspace_' || lpad(n::TEXT, 5, '0'), 'org_a' FROM generate_series(1, 1105) n;
      INSERT INTO "FeedbackDirectory" VALUES ('dataset_a', 'org_a'), ('detached_a', 'org_a'), ('dataset_b', 'org_b');
      INSERT INTO "FeedbackDirectoryWorkspace" VALUES ('workspace_00001', 'dataset_a'), ('workspace_00002', 'dataset_a');
    `);
    const url = new URL(databaseUrl!);
    url.searchParams.set("options", `-c search_path=${schema}`);
    const [{ PrismaClient }, { createPrismaPgAdapter }] = await Promise.all([
      import("../../src/prisma"),
      import("../../src/prisma-adapter"),
    ]);
    prisma = new PrismaClient({ adapter: createPrismaPgAdapter(url.toString()).adapter });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  });

  test("backfills bounded pages, retains IDs, supports old writers and converges on rerun", async () => {
    if (!prisma) throw new Error("Migration test database was not initialized");
    const expand = await readSql("20261206120000_add_knowledge_graphs");
    await client.query(expand);
    await client.query(expand);
    await client.query(`INSERT INTO "Organization" VALUES ('org_new')`);
    await client.query(`INSERT INTO "Workspace" ("id", "organizationId") VALUES ('old_writer', 'org_new')`);
    await client.query(
      `INSERT INTO "FeedbackDirectory" ("id", "organizationId") VALUES ('new_detached', 'org_new')`
    );
    const oldWriter = await client.query<{ knowledgeGraphId: string }>(
      `SELECT "knowledgeGraphId" FROM "Workspace" WHERE "id" = 'old_writer'`
    );
    expect(oldWriter.rows[0].knowledgeGraphId).toMatch(/^[a-z][a-z0-9]{23}$/);
    await backfillKnowledgeGraphs.run({ prisma, signal: new AbortController().signal });
    const validate = await readSql("20261206120002_validate_knowledge_graphs");
    await client.query(validate);
    await client.query(validate);
    const before = (
      await client.query<GraphRow>(
        `SELECT "id", "organizationId", "revision", "document" FROM "KnowledgeGraph" ORDER BY "id"`
      )
    ).rows;
    expect(before).toHaveLength(3);
    expect(
      before.every(
        (graph) =>
          graph.revision === 1 && graph.document.schemaVersion === 1 && graph.document.sections.length === 0
      )
    ).toBe(true);
    expect(
      (await client.query<{ count: number }>(`SELECT COUNT(*)::INT AS count FROM "KnowledgeGraphRevision"`))
        .rows[0].count
    ).toBe(3);
    expect(
      (
        await client.query<{ count: number }>(
          `SELECT COUNT(*)::INT AS count FROM "Workspace" WHERE "knowledgeGraphId" IS NOT NULL`
        )
      ).rows[0].count
    ).toBe(1106);
    expect(
      (
        await client.query<{ count: number }>(
          `SELECT COUNT(*)::INT AS count FROM "FeedbackDirectory" WHERE "knowledgeGraphId" IS NOT NULL`
        )
      ).rows[0].count
    ).toBe(4);
    await expect(
      client.query(
        `UPDATE "Workspace" SET "knowledgeGraphId" = (SELECT "id" FROM "KnowledgeGraph" WHERE "organizationId" = 'org_b') WHERE "id" = 'workspace_00001'`
      )
    ).rejects.toMatchObject({ code: "23503" });
    await backfillKnowledgeGraphs.run({ prisma, signal: new AbortController().signal });
    expect(
      (
        await client.query<GraphRow>(
          `SELECT "id", "organizationId", "revision", "document" FROM "KnowledgeGraph" ORDER BY "id"`
        )
      ).rows
    ).toEqual(before);
    expect(
      (await client.query<{ count: number }>(`SELECT COUNT(*)::INT AS count FROM "KnowledgeGraphRevision"`))
        .rows[0].count
    ).toBe(3);
    await client.query(`DELETE FROM "Organization" WHERE "id" = 'org_a'`);
    expect(
      (await client.query<{ count: number }>(`SELECT COUNT(*)::INT AS count FROM "Workspace"`)).rows[0].count
    ).toBe(1);
  });

  test("the final assignment trigger DDL retains the migration lock timeout", async () => {
    const blocker = new Client(databaseUrl ? getPgConnectionConfig(databaseUrl) : undefined);
    await blocker.connect();
    try {
      await blocker.query(`BEGIN; LOCK TABLE "${schema}"."FeedbackDirectoryWorkspace" IN ROW EXCLUSIVE MODE`);
      // A missing lock timeout fails on this longer deadline, rather than hanging the test runner.
      await client.query("SET statement_timeout = '3s'");
      await expect(
        client.query(await readSql("20261206120002_validate_knowledge_graphs"))
      ).rejects.toMatchObject({ code: "55P03" });
    } finally {
      await blocker.query("ROLLBACK");
      await blocker.end();
      await client.query("RESET lock_timeout; RESET statement_timeout");
    }
  });
});
