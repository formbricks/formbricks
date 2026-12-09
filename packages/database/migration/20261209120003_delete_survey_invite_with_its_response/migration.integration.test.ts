import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { getPgConnectionConfig } from "../../src/pg-connection-config";

/**
 * ENG-7791 (ADR 0078): the trigger that deletes a survey invite with its response, applied from its own
 * migration file to the two tables it joins, shaped as the invite migrations leave them. Opt-in against
 * an isolated database, like the online-upgrade tests: each run works in a schema of its own and drops it.
 *
 * The app's integration suite proves each way the code deletes a response; this proves the file itself:
 * that it can run again, and what one statement over many rows leaves.
 */
const databaseUrl = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;

const migrationSql = () => readFile(path.join(__dirname, "migration.sql"), "utf8");

// The columns the trigger and the foreign keys read, as 20261209120000 and 20261209120001 create them.
const SCHEMA = `
  CREATE TABLE "SurveyInvite" ("id" text PRIMARY KEY, "contactId" text);
  CREATE TABLE "Response" ("id" text PRIMARY KEY, "finished" boolean NOT NULL DEFAULT false, "inviteId" text);
  ALTER TABLE "Response" ADD CONSTRAINT "Response_inviteId_fkey" FOREIGN KEY ("inviteId")
    REFERENCES "SurveyInvite"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
  CREATE UNIQUE INDEX "Response_inviteId_key" ON "Response"("inviteId");
`;

describe.runIf(databaseUrl)("survey invite delete trigger against PostgreSQL", () => {
  const schema = `survey_invite_delete_${randomUUID().replaceAll("-", "")}`;
  const client = new Client(databaseUrl ? getPgConnectionConfig(databaseUrl) : undefined);

  const ids = async (table: "SurveyInvite" | "Response") =>
    (await client.query<{ id: string }>(`SELECT "id" FROM "${table}" ORDER BY "id"`)).rows.map(
      ({ id }) => id
    );

  beforeAll(async () => {
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    await client.query(SCHEMA);
    // Twice: the file is guarded, so a database it already ran on takes it again.
    await client.query(await migrationSql());
    await client.query(await migrationSql());
  });

  afterAll(async () => {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  });

  beforeEach(async () => {
    await client.query(`TRUNCATE "Response", "SurveyInvite"`);
    await client.query(`
      INSERT INTO "SurveyInvite" ("id", "contactId") VALUES
        ('inv_finished', NULL), ('inv_unfinished', NULL), ('inv_kept', NULL), ('inv_unanswered', NULL);
      INSERT INTO "Response" ("id", "finished", "inviteId") VALUES
        ('resp_finished', true, 'inv_finished'), ('resp_unfinished', false, 'inv_unfinished'),
        ('resp_kept', true, 'inv_kept'), ('resp_plain', true, NULL);
    `);
  });

  test("the file installs one trigger, also when it runs again", async () => {
    const { rows } = await client.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger WHERE tgrelid = '"Response"'::regclass AND NOT tgisinternal`
    );
    expect(rows.map(({ tgname }) => tgname)).toEqual(["survey_invite_delete_on_response_delete"]);
  });

  test("one statement deleting finished and unfinished responses takes exactly their invites", async () => {
    await client.query(
      `DELETE FROM "Response" WHERE "id" IN ('resp_finished', 'resp_unfinished', 'resp_plain')`
    );

    expect(await ids("SurveyInvite")).toEqual(["inv_kept", "inv_unanswered"]);
    expect(await ids("Response")).toEqual(["resp_kept"]);
  });

  test("a response deleted inside the Data Retention policy's transaction takes its invite too", async () => {
    await client.query("BEGIN");
    await client.query(`SELECT set_config('formbricks.retention_policy_delete', 'on', true)`);
    await client.query(`DELETE FROM "Response" WHERE "id" = 'resp_finished'`);
    await client.query("COMMIT");

    expect(await ids("SurveyInvite")).not.toContain("inv_finished");
  });

  test("a deleted invite takes its response through the foreign key, and the trigger finds nothing left", async () => {
    await client.query(`DELETE FROM "SurveyInvite" WHERE "id" = 'inv_finished'`);

    expect(await ids("Response")).toEqual(["resp_kept", "resp_plain", "resp_unfinished"]);
    expect(await ids("SurveyInvite")).toEqual(["inv_kept", "inv_unanswered", "inv_unfinished"]);
  });

  test("a delete that removes no response with an invite leaves every invite", async () => {
    await client.query(`DELETE FROM "Response" WHERE "id" = 'resp_plain'`);

    expect(await ids("SurveyInvite")).toEqual([
      "inv_finished",
      "inv_kept",
      "inv_unanswered",
      "inv_unfinished",
    ]);
  });
});
