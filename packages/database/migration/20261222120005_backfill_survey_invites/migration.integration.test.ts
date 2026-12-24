import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createSurveyLinks } from "../20261222120001_create_survey_links/migration";
import { getPgConnectionConfig } from "../../src/pg-connection-config";
import type { PrismaClient } from "../../src/prisma";
import { backfillSurveyInvites } from "./migration";

vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

/**
 * ENG-8346 (ADR 0115, 0116): the invite status column and its trigger, on a database shaped like the
 * previous release, then the backfill that writes the status of the invites made before it and gives an
 * invite still without a distribution its Survey link. Opt-in against an isolated database, like the
 * other migration integration tests: each run works in a schema of its own and drops it.
 */
const databaseUrl = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;

const migrationDir = path.resolve(__dirname, "..");
const readSql = (name: string) => readFile(path.join(migrationDir, name, "migration.sql"), "utf8");

// The previous release's shape of the tables the migrations touch, as Prisma created them.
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
  CREATE TABLE "Response" ("id" text PRIMARY KEY, "surveyId" text NOT NULL REFERENCES "Survey"("id"));
  CREATE TABLE "Display" ("id" text PRIMARY KEY, "surveyId" text NOT NULL REFERENCES "Survey"("id"));
  CREATE TABLE "SurveyInvite" (
    "id" text PRIMARY KEY,
    "created_at" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" timestamp(3) NOT NULL,
    "surveyId" text NOT NULL REFERENCES "Survey"("id") ON UPDATE CASCADE ON DELETE CASCADE,
    "expiresAt" timestamp(3),
    "openedAt" timestamp(3),
    "startedAt" timestamp(3),
    "completedAt" timestamp(3),
    "revokedAt" timestamp(3)
  );
`;

const UPDATED_AT = "2026-01-01 00:00:00";
const AT = "'2026-01-02 00:00:00'";
// More invites than one batch, so the backfill has to page.
const OPENED_INVITES = 6_000;

const SEED = `
  INSERT INTO "Workspace" ("id") VALUES ('ws_a');
  INSERT INTO "Survey" ("id", "workspaceId", "type") VALUES ('s_link', 'ws_a', 'link'), ('s_app', 'ws_a', 'app');
  INSERT INTO "SurveyInvite" ("id", "updated_at", "surveyId", "expiresAt", "openedAt", "startedAt", "completedAt", "revokedAt") VALUES
    ('i_created', '${UPDATED_AT}', 's_link', NULL, NULL, NULL, NULL, NULL),
    ('i_expired', '${UPDATED_AT}', 's_link', ${AT}, NULL, NULL, NULL, NULL),
    ('i_started', '${UPDATED_AT}', 's_link', NULL, ${AT}, ${AT}, NULL, NULL),
    ('i_completed', '${UPDATED_AT}', 's_link', NULL, ${AT}, ${AT}, ${AT}, NULL),
    ('i_revoked', '${UPDATED_AT}', 's_link', NULL, ${AT}, NULL, NULL, ${AT}),
    ('i_completed_revoked', '${UPDATED_AT}', 's_link', NULL, ${AT}, ${AT}, ${AT}, ${AT}),
    ('i_app', '${UPDATED_AT}', 's_app', NULL, ${AT}, NULL, NULL, NULL);
  INSERT INTO "SurveyInvite" ("id", "updated_at", "surveyId", "openedAt")
  SELECT 'i_opened_' || lpad(n::text, 5, '0'), '${UPDATED_AT}', 's_link', ${AT}
  FROM generate_series(1, ${OPENED_INVITES}) AS n;
`;

describe.runIf(databaseUrl)("survey invite status and distribution against PostgreSQL", () => {
  const schema = `survey_invite_status_${randomUUID().replaceAll("-", "")}`;
  const client = new Client(databaseUrl ? getPgConnectionConfig(databaseUrl) : undefined);
  let prisma: PrismaClient;
  let surveyLink: string;

  const rows = async <T extends Record<string, unknown>>(sql: string, values: unknown[] = []) =>
    (await client.query<T>(sql, values)).rows;
  const invite = async (id: string) =>
    (
      await rows<{ status: string; distributionId: string | null }>(
        `SELECT "status"::text, "distributionId" FROM "SurveyInvite" WHERE "id" = $1`,
        [id]
      )
    )[0];
  const statuses = async () =>
    rows<{ status: string; count: number }>(
      `SELECT "status"::text, count(*)::int AS "count" FROM "SurveyInvite" GROUP BY 1 ORDER BY 1`
    );
  const runBackfill = () =>
    backfillSurveyInvites.run({ prisma, signal: new AbortController().signal, databaseUrl: "" });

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
    await client.query(await readSql("20261222120000_add_distributions"));
    await prisma.$transaction((tx) => createSurveyLinks.run!({ prisma, tx }), { timeout: 60_000 });
    // The ENG-8344 backfill already ran before this release's: the invites have no distribution yet.
    await client.query(await readSql("20261222120002_add_distribution_ids"));
    surveyLink = (
      await rows<{ id: string }>(
        `SELECT "id" FROM "Distribution" WHERE "surveyId" = 's_link' AND "isSurveyLink"`
      )
    )[0].id;
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.query("RESET search_path");
    await client.end();
  });

  test("the schema step applies twice and rewrites no invite", async () => {
    const sql = await readSql("20261222120004_add_survey_invite_status");
    await client.query(sql);
    await client.query(sql);

    expect(await statuses()).toEqual([{ status: "created", count: OPENED_INVITES + 7 }]);
    expect(await rows(`SELECT 1 FROM "SurveyInvite" WHERE "distributionId" IS NOT NULL`)).toHaveLength(0);
  });

  test("an invite the previous release inserts gets its status and its survey's Survey link", async () => {
    await client.query(
      `INSERT INTO "SurveyInvite" ("id", "updated_at", "surveyId", "openedAt") VALUES ('i_old_pod', now(), 's_link', now())`
    );

    expect(await invite("i_old_pod")).toMatchObject({ status: "opened", distributionId: surveyLink });
  });

  test("a run cut off after one batch on every deploy still finishes: each run takes up what is left", async () => {
    // Docker stops a deploy at 300 s, modelled as one statement per run: a run that starts over from the
    // first invite redoes the same batch on every deploy and never reaches the rest.
    const cutOffRun = async () => {
      const controller = new AbortController();
      const budgeted = new Proxy(prisma, {
        get: (target, property, receiver) => {
          const value = Reflect.get(target, property, receiver) as unknown;
          if (property === "$queryRaw" && typeof value === "function") {
            return (...args: unknown[]) =>
              (value as (...a: unknown[]) => Promise<unknown>)
                .apply(target, args)
                .finally(() => controller.abort());
          }
          return value;
        },
      });
      await backfillSurveyInvites
        .run({ prisma: budgeted, signal: controller.signal, databaseUrl: "" })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) throw error;
        });
    };
    const stillCreated = async () =>
      (await rows(`SELECT 1 FROM "SurveyInvite" WHERE "status" = 'created' AND "openedAt" IS NOT NULL`))
        .length;

    expect(await stillCreated()).toBeGreaterThan(0);
    for (let deploy = 0; deploy < 4 && (await stillCreated()) > 0; deploy++) {
      await cutOffRun();
    }

    expect(await stillCreated()).toBe(0);
  });

  test("the backfill writes every invite's status from its timestamps and its Survey link, and reruns as a no-op", async () => {
    await runBackfill();
    await runBackfill();

    expect(await statuses()).toEqual([
      { status: "completed", count: 2 },
      // Expired is never stored: it is read from the expiry.
      { status: "created", count: 2 },
      { status: "opened", count: OPENED_INVITES + 2 },
      { status: "revoked", count: 1 },
      { status: "started", count: 1 },
    ]);
    expect(await invite("i_completed_revoked")).toMatchObject({ status: "completed" });
    expect(
      await rows(
        `SELECT 1 FROM "SurveyInvite" WHERE "surveyId" = 's_link' AND "distributionId" IS DISTINCT FROM $1`,
        [surveyLink]
      )
    ).toHaveLength(0);
    // An app survey has no Survey link: its invite keeps none.
    expect(await invite("i_app")).toMatchObject({ status: "opened", distributionId: null });
    // Written, not edited: the invites keep their own `updated_at`.
    expect(
      await rows(`SELECT 1 FROM "SurveyInvite" WHERE "id" <> 'i_old_pod' AND "updated_at" <> '${UPDATED_AT}'`)
    ).toHaveLength(0);
  });

  test("the status moves in the statement that writes the timestamp, and a write to it alone is undone", async () => {
    await client.query(`UPDATE "SurveyInvite" SET "openedAt" = now() WHERE "id" = 'i_created'`);
    expect(await invite("i_created")).toMatchObject({ status: "opened" });

    await client.query(`UPDATE "SurveyInvite" SET "startedAt" = now() WHERE "id" = 'i_created'`);
    expect(await invite("i_created")).toMatchObject({ status: "started" });

    await client.query(`UPDATE "SurveyInvite" SET "revokedAt" = now() WHERE "id" = 'i_created'`);
    expect(await invite("i_created")).toMatchObject({ status: "revoked" });

    await client.query(`UPDATE "SurveyInvite" SET "completedAt" = now() WHERE "id" = 'i_created'`);
    expect(await invite("i_created")).toMatchObject({ status: "completed" });

    await client.query(`UPDATE "SurveyInvite" SET "status" = 'created' WHERE "id" = 'i_created'`);
    expect(await invite("i_created")).toMatchObject({ status: "completed" });
  });

  test("an invite inserted with a distribution keeps it", async () => {
    const otherLink = "cotherlink00000000000001";
    await client.query(
      `INSERT INTO "Distribution" ("id", "updated_at", "name", "type", "status", "surveyId", "workspaceId")
       VALUES ($1, now(), 'Newsletter', 'link', 'active', 's_link', 'ws_a')`,
      [otherLink]
    );
    await client.query(
      `INSERT INTO "SurveyInvite" ("id", "updated_at", "surveyId", "distributionId") VALUES ('i_new', now(), 's_link', $1)`,
      [otherLink]
    );

    expect(await invite("i_new")).toMatchObject({ status: "created", distributionId: otherLink });
  });
});
