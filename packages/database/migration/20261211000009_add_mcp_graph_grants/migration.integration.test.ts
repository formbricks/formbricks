import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { getPgConnectionConfig } from "../../src/pg-connection-config";

const databaseUrl = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;

describe.runIf(databaseUrl)("named OAuth graph grant migration against PostgreSQL", () => {
  const schema = `mcp_graph_grants_${randomUUID().replaceAll("-", "")}`;
  const client = new Client(databaseUrl ? getPgConnectionConfig(databaseUrl) : undefined);
  beforeAll(async () => {
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}"`);
    await client.query(`
      CREATE TYPE "KnowledgeGraphGrantPermission" AS ENUM ('read','manage');
      CREATE TABLE "Organization" (id TEXT PRIMARY KEY);
      CREATE TABLE "McpGrant" (id TEXT PRIMARY KEY);
      CREATE TABLE "KnowledgeGraph" (id TEXT PRIMARY KEY, "organizationId" TEXT NOT NULL, UNIQUE (id,"organizationId"));
      CREATE FUNCTION enqueue_authzed_projection() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
      INSERT INTO "Organization" VALUES ('a'),('b');
      INSERT INTO "McpGrant" VALUES ('connection');
      INSERT INTO "KnowledgeGraph" VALUES ('graph_a','a'),('graph_b','b');
    `);
  });
  afterAll(async () => {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  });
  test("converges on existing tables, enforces both scoped foreign keys and cascades connection cleanup", async () => {
    const sql = await readFile(path.join(__dirname, "migration.sql"), "utf8");
    await client.query(sql);
    await client.query(sql);
    await client.query(`INSERT INTO "McpKnowledgeGraphAccess" VALUES ('connection','a',now(),false)`);
    await expect(
      client.query(`INSERT INTO "McpKnowledgeGraphAccess" VALUES ('missing','a',now(),false)`)
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      client.query(`INSERT INTO "McpKnowledgeGraphAccess" VALUES ('connection','missing',now(),false)`)
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      client.query(`INSERT INTO "McpKnowledgeGraphGrant" VALUES ('connection','a','graph_b','manage')`)
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      client.query(`INSERT INTO "McpKnowledgeGraphGrant" VALUES ('connection','b','graph_b','manage')`)
    ).rejects.toMatchObject({ code: "23503" });
    await client.query(`INSERT INTO "McpKnowledgeGraphGrant" VALUES ('connection','a','graph_a','read')`);
    await client.query(`INSERT INTO "McpKnowledgeGraphAccess" VALUES ('connection','b',now(),true)`);
    await client.query(`INSERT INTO "McpKnowledgeGraphGrant" VALUES ('connection','b','graph_b','manage')`);
    await client.query(`DELETE FROM "McpGrant" WHERE id='connection'`);
    expect((await client.query(`SELECT * FROM "McpKnowledgeGraphAccess"`)).rows).toEqual([]);
    expect((await client.query(`SELECT * FROM "McpKnowledgeGraphGrant"`)).rows).toEqual([]);
    expect((await client.query(`SELECT id FROM "KnowledgeGraph" ORDER BY id`)).rows).toEqual([
      { id: "graph_a" },
      { id: "graph_b" },
    ]);
  });
});
