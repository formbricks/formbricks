import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { getPgConnectionConfig } from "../../src/pg-connection-config";

const databaseUrl = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;

describe.runIf(databaseUrl)("Knowledge Graph credential migration against PostgreSQL", () => {
  const schema = `graph_credentials_${randomUUID().replaceAll("-", "")}`;
  const client = new Client(databaseUrl ? getPgConnectionConfig(databaseUrl) : undefined);

  beforeAll(async () => {
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}"`);
    await client.query(`
      CREATE TABLE "ApiKey" ("id" TEXT PRIMARY KEY, "organizationId" TEXT NOT NULL);
      CREATE TABLE "KnowledgeGraph" ("id" TEXT PRIMARY KEY, "organizationId" TEXT NOT NULL, UNIQUE ("id", "organizationId"));
      INSERT INTO "ApiKey" VALUES ('key_a','org_a'), ('key_b','org_b');
      INSERT INTO "KnowledgeGraph" VALUES ('graph_a','org_a'), ('graph_b','org_b');
    `);
  });

  afterAll(async () => {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  });

  test("reruns safely, rejects cross-organization references and cascades credential cleanup", async () => {
    const sql = await readFile(path.join(__dirname, "migration.sql"), "utf8");
    await client.query(sql);
    await client.query(sql);
    await expect(
      client.query(`INSERT INTO "ApiKeyKnowledgeGraphAccess" VALUES ('key_a','org_b',now(),false)`)
    ).rejects.toMatchObject({ code: "23503" });
    await client.query(`INSERT INTO "ApiKeyKnowledgeGraphAccess" VALUES ('key_a','org_a',now(),false)`);
    await expect(
      client.query(`INSERT INTO "ApiKeyKnowledgeGraphGrant" VALUES ('key_a','org_a','graph_b','manage')`)
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      client.query(`INSERT INTO "ApiKeyKnowledgeGraphGrant" VALUES ('key_a','org_b','graph_b','manage')`)
    ).rejects.toMatchObject({ code: "23503" });
    await client.query(`INSERT INTO "ApiKeyKnowledgeGraphGrant" VALUES ('key_a','org_a','graph_a','read')`);
    await client.query(`DELETE FROM "ApiKey" WHERE "id"='key_a'`);
    expect((await client.query(`SELECT * FROM "ApiKeyKnowledgeGraphAccess"`)).rows).toEqual([]);
    expect((await client.query(`SELECT * FROM "ApiKeyKnowledgeGraphGrant"`)).rows).toEqual([]);
    expect((await client.query(`SELECT "id" FROM "KnowledgeGraph" ORDER BY "id"`)).rows).toEqual([
      { id: "graph_a" },
      { id: "graph_b" },
    ]);
  });
});
