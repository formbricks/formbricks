import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { getPgConnectionConfig } from "../../src/pg-connection-config";

/**
 * ENG-8571: Finish later is on for new distributions and stays off for the ones that exist. Opt-in against an
 * isolated database, like the other migration tests: it works in a schema of its own and drops it.
 */
const databaseUrl = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;

describe.runIf(databaseUrl)("the Finish later column of distributions", () => {
  const schema = `distribution_finish_later_${randomUUID().replaceAll("-", "")}`;
  const client = new Client(databaseUrl ? getPgConnectionConfig(databaseUrl) : undefined);

  beforeAll(async () => {
    const migrationSql = await readFile(path.join(__dirname, "migration.sql"), "utf8");
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    await client.query(`CREATE TABLE "Distribution" ("id" text PRIMARY KEY)`);
    await client.query(`INSERT INTO "Distribution" ("id") VALUES ('existing')`);
    await client.query(migrationSql);
    // Names no `finishLater`, as the previous release's servers and the Survey link trigger insert.
    await client.query(`INSERT INTO "Distribution" ("id") VALUES ('new')`);
    await client.query(migrationSql);
  });

  afterAll(async () => {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  });

  test("leaves existing distributions empty and starts new ones with it on, also when it runs again", async () => {
    const { rows } = await client.query(`SELECT "id", "finishLater" FROM "Distribution" ORDER BY "id"`);

    expect(rows).toEqual([
      { id: "existing", finishLater: null },
      { id: "new", finishLater: { enabled: true, duration: "1w" } },
    ]);
  });
});
