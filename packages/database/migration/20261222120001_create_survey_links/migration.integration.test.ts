import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { getPgConnectionConfig } from "../../src/pg-connection-config";
import type { PrismaClient } from "../../src/prisma";
import { createSurveyLinks } from "./migration";

vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

/**
 * ENG-8343: the distributions upgrade (schema step, then a Survey link for every link survey) on a
 * database shaped like the previous release, then the trigger that keeps the Survey link for every later
 * writer. Opt-in against an isolated database, like the other migration integration tests: each run works
 * in a schema of its own and drops it.
 */
const databaseUrl = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;

const migrationDir = path.resolve(__dirname, "..");
const readSql = (name: string) => readFile(path.join(migrationDir, name, "migration.sql"), "utf8");

// The previous release's shape of the tables the migration touches, as Prisma created them.
const PREVIOUS_SCHEMA = `
  CREATE TYPE "SurveyType" AS ENUM ('link', 'app');
  CREATE TABLE "Workspace" ("id" text PRIMARY KEY);
  CREATE TABLE "Survey" (
    "id" text PRIMARY KEY,
    "workspaceId" text NOT NULL REFERENCES "Workspace"("id") ON UPDATE CASCADE ON DELETE CASCADE,
    "type" "SurveyType" NOT NULL DEFAULT 'app',
    "singleUse" jsonb DEFAULT '{"enabled": false, "isEncrypted": true}',
    "isVerifyEmailEnabled" boolean NOT NULL DEFAULT false,
    "pin" text,
    "recaptcha" jsonb DEFAULT '{"enabled": false, "threshold":0.1}',
    "metadata" jsonb NOT NULL DEFAULT '{}',
    "slug" text
  );
  CREATE UNIQUE INDEX "Survey_slug_key" ON "Survey"("slug");
  CREATE UNIQUE INDEX "Survey_id_workspaceId_key" ON "Survey"("id", "workspaceId");
`;

const SHARE_CARD = { title: { default: "Tell us" }, description: { default: "Two minutes" } };
const RECAPTCHA = { enabled: true, threshold: 0.5 };
const LINK_SURVEYS = 2_500;

const SEED = `
  INSERT INTO "Workspace" ("id") VALUES ('ws_a'), ('ws_b');
  INSERT INTO "Survey" ("id", "workspaceId", "type", "singleUse", "isVerifyEmailEnabled", "pin", "recaptcha", "metadata", "slug") VALUES
    ('s_guarded', 'ws_a', 'link', '{"enabled": true, "isEncrypted": true, "heading": "Done"}', true, '1234',
      '${JSON.stringify(RECAPTCHA)}', '${JSON.stringify(SHARE_CARD)}', 'tell-us'),
    ('s_null_single_use', 'ws_a', 'link', NULL, false, NULL, NULL, '{}', NULL);
  INSERT INTO "Survey" ("id", "workspaceId", "type") VALUES ('s_app', 'ws_b', 'app');
  INSERT INTO "Survey" ("id", "workspaceId", "type")
  SELECT 's' || lpad(n::text, 6, '0'), (ARRAY['ws_a', 'ws_b'])[1 + n % 2], 'link'
  FROM generate_series(1, ${LINK_SURVEYS}) AS n;
`;

type TSurveyLinkRow = {
  id: string;
  name: string;
  type: string;
  status: string;
  workspaceId: string;
  access: string;
  pin: string | null;
  isVerifyEmailEnabled: boolean;
  recaptcha: Record<string, unknown> | null;
  metadata: Record<string, unknown>;
  slug: string | null;
};

describe.runIf(databaseUrl)("distributions upgrade against PostgreSQL", () => {
  const schema = `distributions_${randomUUID().replaceAll("-", "")}`;
  const client = new Client(databaseUrl ? getPgConnectionConfig(databaseUrl) : undefined);
  let prisma: PrismaClient;

  const rows = async <T extends Record<string, unknown>>(sql: string, values: unknown[] = []) =>
    (await client.query<T>(sql, values)).rows;
  const surveyLinksOf = (surveyId: string) =>
    rows<TSurveyLinkRow>(
      `SELECT "id", "name", "type"::text AS "type", "status"::text AS "status", "workspaceId",
              "access"::text AS "access", "pin", "isVerifyEmailEnabled", "recaptcha", "metadata", "slug"
       FROM "Distribution" WHERE "surveyId" = $1 AND "isSurveyLink"`,
      [surveyId]
    );
  const runCreateSurveyLinks = () =>
    prisma.$transaction((tx) => createSurveyLinks.run!({ prisma, tx }), { timeout: 60_000 });

  beforeAll(async () => {
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    await client.query(PREVIOUS_SCHEMA);
    await client.query(SEED);
    const url = new URL(databaseUrl!);
    url.searchParams.set("options", `-c search_path=${schema}`);
    const [{ PrismaClient }, { createPrismaPgAdapter }] = await Promise.all([
      import("../../src/prisma"),
      import("../../src/prisma-adapter"),
    ]);
    prisma = new PrismaClient({ adapter: createPrismaPgAdapter(url.toString()).adapter });
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  });

  test("the schema step applies twice and creates no row", async () => {
    const sql = await readSql("20261222120000_add_distributions");
    await client.query(sql);
    await client.query(sql);

    expect(await rows(`SELECT 1 FROM "Distribution"`)).toHaveLength(0);
  });

  test("every link survey gets exactly one active Survey link with its settings, and app surveys none", async () => {
    await runCreateSurveyLinks();
    await runCreateSurveyLinks();

    expect(await rows(`SELECT 1 FROM "Distribution"`)).toHaveLength(LINK_SURVEYS + 2);
    expect(
      await rows(`SELECT "surveyId" FROM "Distribution" GROUP BY "surveyId" HAVING count(*) > 1`)
    ).toHaveLength(0);
    expect(await surveyLinksOf("s_app")).toHaveLength(0);

    const [guarded] = await surveyLinksOf("s_guarded");
    const { id, ...settings } = guarded;
    expect(id).toMatch(/^[0-9a-z]+$/);
    expect(settings).toEqual({
      name: "Survey link",
      type: "link",
      status: "active",
      workspaceId: "ws_a",
      access: "invite_only",
      pin: "1234",
      isVerifyEmailEnabled: true,
      recaptcha: RECAPTCHA,
      metadata: SHARE_CARD,
      slug: "tell-us",
    });

    const [plain] = await surveyLinksOf("s_null_single_use");
    expect(plain).toMatchObject({ access: "anyone", pin: null, isVerifyEmailEnabled: false, slug: null });
  });

  test("a link survey inserted afterwards gets its Survey link, and an app survey none", async () => {
    await client.query(
      `INSERT INTO "Survey" ("id", "workspaceId", "type", "pin") VALUES ('s_new', 'ws_a', 'link', '4321')`
    );
    await client.query(
      `INSERT INTO "Survey" ("id", "workspaceId", "type") VALUES ('s_new_app', 'ws_a', 'app')`
    );

    expect(await surveyLinksOf("s_new")).toEqual([
      expect.objectContaining({ name: "Survey link", status: "active", access: "anyone", pin: "4321" }),
    ]);
    expect(await surveyLinksOf("s_new_app")).toHaveLength(0);
  });

  test("an app survey switched to link gets its Survey link once, and keeps it when switched back", async () => {
    await client.query(`UPDATE "Survey" SET "type" = 'link' WHERE "id" = 's_app'`);
    const [created] = await surveyLinksOf("s_app");
    expect(created).toMatchObject({ status: "active", workspaceId: "ws_b" });

    await client.query(`UPDATE "Survey" SET "type" = 'app' WHERE "id" = 's_app'`);
    await client.query(`UPDATE "Survey" SET "type" = 'link' WHERE "id" = 's_app'`);
    expect(await surveyLinksOf("s_app")).toEqual([created]);
  });

  test("a change to the survey's link settings reaches its Survey link", async () => {
    await client.query(
      `UPDATE "Survey" SET "pin" = NULL, "isVerifyEmailEnabled" = false, "slug" = 'renamed',
         "singleUse" = '{"enabled": false, "isEncrypted": true}', "metadata" = '{}',
         "recaptcha" = '{"enabled": false, "threshold": 0.1}'
       WHERE "id" = 's_guarded'`
    );

    expect(await surveyLinksOf("s_guarded")).toEqual([
      expect.objectContaining({
        access: "anyone",
        pin: null,
        isVerifyEmailEnabled: false,
        slug: "renamed",
        metadata: {},
        recaptcha: { enabled: false, threshold: 0.1 },
      }),
    ]);

    await client.query(`UPDATE "Survey" SET "singleUse" = '{"enabled": true}' WHERE "id" = 's_guarded'`);
    expect(await surveyLinksOf("s_guarded")).toEqual([expect.objectContaining({ access: "invite_only" })]);
  });

  test("deleting a survey deletes its distributions", async () => {
    await client.query(`DELETE FROM "Survey" WHERE "id" = 's_new'`);
    expect(await rows(`SELECT 1 FROM "Distribution" WHERE "surveyId" = 's_new'`)).toHaveLength(0);
  });
});
