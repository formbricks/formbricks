import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { getPgConnectionConfig } from "../../src/pg-connection-config";

/**
 * ENG-7393: the two migrations that turn "ApiKey"."createdBy" into a foreign key to "User", applied to
 * the columns they touch. Opt-in against an isolated database, like the other online-upgrade tests: each
 * run works in a schema of its own and drops it.
 */
const connection = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;

const readMigration = (folder: string) =>
  readFile(path.join(__dirname, "..", folder, "migration.sql"), "utf8");

describe.runIf(connection)("API key creator foreign key upgrade against PostgreSQL", () => {
  const schema = `api_key_creator_${randomUUID().replaceAll("-", "")}`;
  const client = new Client(connection ? getPgConnectionConfig(connection) : undefined);

  const apply = async () => {
    await client.query(await readMigration("20261221120000_add_api_key_creator_foreign_key"));
    await client.query(await readMigration("20261221120001_validate_api_key_creator_foreign_key"));
  };

  const creators = async () =>
    (
      await client.query<{ id: string; createdBy: string | null }>(
        `SELECT id, "createdBy" FROM "ApiKey" ORDER BY id`
      )
    ).rows;

  beforeAll(async () => {
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}";
      CREATE TABLE "User"(id TEXT PRIMARY KEY);
      CREATE TABLE "ApiKey"(id TEXT PRIMARY KEY, "createdBy" TEXT);`);
  });

  beforeEach(async () => {
    await client.query(`ALTER TABLE "ApiKey" DROP CONSTRAINT IF EXISTS "ApiKey_createdBy_fkey";
      DROP INDEX IF EXISTS "ApiKey_createdBy_idx";
      TRUNCATE "ApiKey", "User";
      INSERT INTO "User" VALUES ('alice'), ('bob');
      INSERT INTO "ApiKey" VALUES ('key_alice', 'alice'), ('key_bob', 'bob'),
        ('key_deleted_creator', 'gone'), ('key_legacy', NULL);`);
  });

  afterAll(async () => {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  });

  test("clears only references to users that no longer exist, and leaves the constraint validated", async () => {
    await apply();

    expect(await creators()).toEqual([
      { id: "key_alice", createdBy: "alice" },
      { id: "key_bob", createdBy: "bob" },
      { id: "key_deleted_creator", createdBy: null },
      { id: "key_legacy", createdBy: null },
    ]);
    expect(
      (
        await client.query(`SELECT confdeltype, confupdtype, convalidated FROM pg_constraint
          WHERE conrelid = '"ApiKey"'::regclass AND conname = 'ApiKey_createdBy_fkey'`)
      ).rows
    ).toEqual([{ confdeltype: "n", confupdtype: "c", convalidated: true }]);
  });

  test("deleting a user keeps their keys and clears the creator", async () => {
    await apply();
    await client.query(`DELETE FROM "User" WHERE id = 'alice'`);

    expect(await creators()).toContainEqual({ id: "key_alice", createdBy: null });
    expect(await creators()).toContainEqual({ id: "key_bob", createdBy: "bob" });
  });

  test("a key naming a user that does not exist is refused", async () => {
    await apply();

    await expect(client.query(`INSERT INTO "ApiKey" VALUES ('key_new', 'nobody')`)).rejects.toMatchObject({
      code: "23503",
      constraint: "ApiKey_createdBy_fkey",
    });
  });

  test("reruns, and converges on a schema db:push already built", async () => {
    await client.query(`DELETE FROM "ApiKey" WHERE id = 'key_deleted_creator';
      CREATE INDEX "ApiKey_createdBy_idx" ON "ApiKey"("createdBy");
      ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_createdBy_fkey" FOREIGN KEY ("createdBy")
        REFERENCES "User"(id) ON DELETE SET NULL ON UPDATE CASCADE;`);

    await apply();
    await apply();

    expect(
      (
        await client.query(`SELECT count(*)::int AS constraints FROM pg_constraint
          WHERE conrelid = '"ApiKey"'::regclass AND conname = 'ApiKey_createdBy_fkey'`)
      ).rows
    ).toEqual([{ constraints: 1 }]);
    expect(
      (
        await client.query(`SELECT count(*)::int AS indexes FROM pg_indexes WHERE indexname = 'ApiKey_createdBy_idx'
        AND schemaname = current_schema()`)
      ).rows
    ).toEqual([{ indexes: 1 }]);
  });
});
