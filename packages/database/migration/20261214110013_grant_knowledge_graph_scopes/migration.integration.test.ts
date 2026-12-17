import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { grantKnowledgeGraphScopesToClients } from "../20261214110014_grant_knowledge_graph_scopes_to_clients/migration";
import { getPgConnectionConfig } from "../../src/pg-connection-config";
import type { MigrationScript } from "../../src/scripts/migration-runner";
import { grantKnowledgeGraphScopes } from "./migration";

const connection = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;

describe.runIf(connection)("Knowledge Graph scope upgrade through the real migration runner", () => {
  const schema = `kg_scope_upgrade_${randomUUID().replaceAll("-", "")}`;
  const client = new Client(connection ? getPgConnectionConfig(connection) : undefined);
  let runDataMigration: (migration: MigrationScript) => Promise<void>;

  beforeAll(async () => {
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}"`);
    const schemaUrl = new URL(connection!);
    schemaUrl.searchParams.set("options", `-c search_path=${schema}`);
    process.env.MIGRATE_DATABASE_URL = schemaUrl.toString();
    ({ runDataMigration } = await import("../../src/scripts/migration-runner"));
    await client.query(`
      CREATE TYPE "DataMigrationStatus" AS ENUM ('pending','applied','failed');
      CREATE TABLE "DataMigration"(id TEXT PRIMARY KEY,started_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        finished_at TIMESTAMP(3),name TEXT NOT NULL UNIQUE,status "DataMigrationStatus" NOT NULL);
      CREATE TABLE "oauthResource"(id TEXT PRIMARY KEY,identifier TEXT, "allowedScopes" TEXT[],"updatedAt" TIMESTAMP);
      CREATE TABLE "oauthClient"(id TEXT PRIMARY KEY,scopes TEXT[],"skipConsent" BOOLEAN,"updatedAt" TIMESTAMP);
      CREATE TABLE "oauthConsent"(id TEXT PRIMARY KEY,scopes TEXT[]);
    `);
  });
  beforeEach(async () => {
    await client.query(`TRUNCATE "DataMigration","oauthResource","oauthClient","oauthConsent";
      INSERT INTO "oauthResource" VALUES
        ('mcp','https://previous-host.test/api/mcp',ARRAY['surveys:read'],NULL),
        ('other','https://previous-host.test/userinfo',ARRAY['openid'],NULL);
      INSERT INTO "oauthClient" VALUES
        ('read',ARRAY['surveys:read'],false,NULL),
        ('write',ARRAY['dashboards:write'],NULL,NULL),
        ('audience',ARRAY['audience:read'],false,NULL),
        ('organization',ARRAY['organization:read'],false,NULL),
        ('both',ARRAY['responses:read','responses:write'],false,NULL),
        ('skip',ARRAY['surveys:read','surveys:write'],true,NULL),
        ('identity',ARRAY['openid'],false,NULL);
      INSERT INTO "oauthConsent" VALUES ('existing',ARRAY['surveys:read']);`);
  });
  afterAll(async () => {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  });

  test("repairs old ceilings, preserves consent, and safely replays", async () => {
    for (let replay = 0; replay < 2; replay++) {
      await runDataMigration(grantKnowledgeGraphScopes);
      await runDataMigration(grantKnowledgeGraphScopesToClients);
      expect((await client.query(`SELECT id,scopes FROM "oauthClient" ORDER BY id`)).rows).toEqual([
        { id: "audience", scopes: ["audience:read", "knowledgeGraphs:read"] },
        {
          id: "both",
          scopes: ["responses:read", "responses:write", "knowledgeGraphs:read", "knowledgeGraphs:write"],
        },
        { id: "identity", scopes: ["openid"] },
        { id: "organization", scopes: ["organization:read", "knowledgeGraphs:read"] },
        { id: "read", scopes: ["surveys:read", "knowledgeGraphs:read"] },
        { id: "skip", scopes: ["surveys:read", "surveys:write"] },
        { id: "write", scopes: ["dashboards:write", "knowledgeGraphs:write"] },
      ]);
      expect((await client.query(`SELECT id,"allowedScopes" FROM "oauthResource" ORDER BY id`)).rows).toEqual(
        [
          { id: "mcp", allowedScopes: ["surveys:read", "knowledgeGraphs:read", "knowledgeGraphs:write"] },
          { id: "other", allowedScopes: ["openid"] },
        ]
      );
      expect((await client.query(`SELECT scopes FROM "oauthConsent" WHERE id='existing'`)).rows).toEqual([
        { scopes: ["surveys:read"] },
      ]);
      // Force actual SQL replay too, rather than only exercising the runner's applied-row shortcut.
      await client.query(`DELETE FROM "DataMigration"`);
    }
  });

  test("a failed write-ceiling update rolls back the read-ceiling update and can resume", async () => {
    await client.query(`CREATE FUNCTION reject_write_scope() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.scopes @> ARRAY['knowledgeGraphs:write'] THEN RAISE EXCEPTION 'injected upgrade failure'; END IF;
      RETURN NEW; END $$;
      CREATE TRIGGER fail_write BEFORE UPDATE ON "oauthClient" FOR EACH ROW EXECUTE FUNCTION reject_write_scope();`);
    try {
      await expect(runDataMigration(grantKnowledgeGraphScopesToClients)).rejects.toThrow(
        "injected upgrade failure"
      );
      expect(
        (
          await client.query(`SELECT count(*)::int AS count FROM "oauthClient"
        WHERE scopes && ARRAY['knowledgeGraphs:read','knowledgeGraphs:write']`)
        ).rows
      ).toEqual([{ count: 0 }]);
    } finally {
      await client.query(`DROP TRIGGER fail_write ON "oauthClient"; DROP FUNCTION reject_write_scope()`);
    }
    await runDataMigration(grantKnowledgeGraphScopesToClients);
    expect((await client.query(`SELECT scopes FROM "oauthClient" WHERE id='read'`)).rows).toEqual([
      { scopes: ["surveys:read", "knowledgeGraphs:read"] },
    ]);
  });
});
