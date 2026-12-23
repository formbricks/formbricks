import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createSurveyLinks } from "../20261222120001_create_survey_links/migration";
import { getPgConnectionConfig } from "../../src/pg-connection-config";
import type { PrismaClient } from "../../src/prisma";
import { backfillDistributionIds } from "./migration";

vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

/**
 * ENG-8344 (ADR 0113): the distributions upgrade on a database shaped like the previous release, from the
 * Distribution table to the backfill that points the old responses, displays and invites of every link
 * survey at its Survey link. Opt-in against an isolated database, like the other migration integration
 * tests: each run works in a schema of its own and drops it.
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
  CREATE TABLE "Response" (
    "id" text PRIMARY KEY,
    "created_at" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" timestamp(3) NOT NULL,
    "surveyId" text NOT NULL REFERENCES "Survey"("id") ON UPDATE CASCADE ON DELETE CASCADE
  );
  CREATE TABLE "Display" (
    "id" text PRIMARY KEY,
    "created_at" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" timestamp(3) NOT NULL,
    "surveyId" text NOT NULL REFERENCES "Survey"("id") ON UPDATE CASCADE ON DELETE CASCADE
  );
  CREATE TABLE "SurveyInvite" (
    "id" text PRIMARY KEY,
    "created_at" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" timestamp(3) NOT NULL,
    "surveyId" text NOT NULL REFERENCES "Survey"("id") ON UPDATE CASCADE ON DELETE CASCADE
  );
`;

// More rows than one batch, so the backfill has to page.
const LINK_RESPONSES = 12_500;
const UPDATED_AT = "2026-01-01 00:00:00";

const SEED = `
  INSERT INTO "Workspace" ("id") VALUES ('ws_a');
  INSERT INTO "Survey" ("id", "workspaceId", "type") VALUES
    ('s_link', 'ws_a', 'link'), ('s_other', 'ws_a', 'link'), ('s_app', 'ws_a', 'app'),
    ('s_was_link', 'ws_a', 'link'), ('s_quiet', 'ws_a', 'link');
  INSERT INTO "Response" ("id", "updated_at", "surveyId")
  SELECT 'r' || lpad(n::text, 6, '0'), '${UPDATED_AT}', (ARRAY['s_link', 's_other', 's_app', 's_was_link'])[1 + n % 4]
  FROM generate_series(1, ${LINK_RESPONSES}) AS n;
  INSERT INTO "Display" ("id", "updated_at", "surveyId")
  SELECT 'd' || lpad(n::text, 6, '0'), '${UPDATED_AT}', (ARRAY['s_link', 's_other', 's_app', 's_was_link'])[1 + n % 4]
  FROM generate_series(1, ${LINK_RESPONSES}) AS n;
  INSERT INTO "SurveyInvite" ("id", "updated_at", "surveyId") VALUES
    ('i_link', '${UPDATED_AT}', 's_link'), ('i_other', '${UPDATED_AT}', 's_other');
`;

type TGroup = { surveyId: string; distributionId: string | null; count: number };
const groupKey = (group: TGroup) => `${group.surveyId} ${group.distributionId ?? ""}`;
const sortGroups = (groups: TGroup[]) => [...groups].sort((a, b) => groupKey(a).localeCompare(groupKey(b)));

describe.runIf(databaseUrl)("distribution ID backfill against PostgreSQL", () => {
  const schema = `distribution_ids_${randomUUID().replaceAll("-", "")}`;
  const client = new Client(databaseUrl ? getPgConnectionConfig(databaseUrl) : undefined);
  let prisma: PrismaClient;

  const rows = async <T extends Record<string, unknown>>(sql: string, values: unknown[] = []) =>
    (await client.query<T>(sql, values)).rows;
  const surveyLinkOf = async (surveyId: string) =>
    (
      await rows<{ id: string }>(`SELECT "id" FROM "Distribution" WHERE "surveyId" = $1 AND "isSurveyLink"`, [
        surveyId,
      ])
    )[0].id;
  // How the table's rows of each survey are attributed: survey → distribution ID (or null) → row count.
  const attribution = async (table: "Response" | "Display" | "SurveyInvite") =>
    sortGroups(
      await rows<TGroup>(
        `SELECT "surveyId", "distributionId", count(*)::int AS "count" FROM "${table}" GROUP BY 1, 2`
      )
    );
  const runBackfill = () =>
    backfillDistributionIds.run({ prisma, signal: new AbortController().signal, databaseUrl: "" });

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
    // A survey that was a link survey and is an app survey now: its Survey link stays.
    await client.query(`UPDATE "Survey" SET "type" = 'app' WHERE "id" = 's_was_link'`);
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.query("RESET search_path");
    await client.end();
  });

  test("the schema step applies twice and fills nothing", async () => {
    const sql = await readSql("20261222120002_add_distribution_ids");
    await client.query(sql);
    await client.query(sql);

    expect(await rows(`SELECT 1 FROM "Response" WHERE "distributionId" IS NOT NULL`)).toHaveLength(0);
  });

  test("a run cut off at the same point on every deploy still finishes: each run takes up what is left", async () => {
    // Docker stops a deploy at 300 s. Modelled as a budget of statements per run: the run is aborted after
    // its fifth statement, every time. A run that starts over from the first row spends its whole budget
    // on rows already done and never reaches the rest.
    const cutOffRun = async () => {
      const controller = new AbortController();
      let statements = 0;
      const counted = <T>(result: Promise<T>) =>
        result.finally(() => {
          statements += 1;
          if (statements >= 5) controller.abort();
        });
      const budgeted = new Proxy(prisma, {
        get: (target, property, receiver) => {
          const value = Reflect.get(target, property, receiver) as unknown;
          if ((property === "$queryRaw" || property === "$executeRaw") && typeof value === "function") {
            return (...args: unknown[]) =>
              counted((value as (...a: unknown[]) => Promise<unknown>).apply(target, args));
          }
          return value;
        },
      });
      await backfillDistributionIds
        .run({ prisma: budgeted, signal: controller.signal, databaseUrl: "" })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) throw error;
        });
    };
    const emptyLinkRows = async () =>
      (
        await rows<{ count: number }>(
          `SELECT ((SELECT count(*) FROM "Response" t JOIN "Survey" s ON s."id" = t."surveyId"
                   WHERE s."type" = 'link' AND t."distributionId" IS NULL)
                + (SELECT count(*) FROM "Display" t JOIN "Survey" s ON s."id" = t."surveyId"
                   WHERE s."type" = 'link' AND t."distributionId" IS NULL)
                + (SELECT count(*) FROM "SurveyInvite" t JOIN "Survey" s ON s."id" = t."surveyId"
                   WHERE s."type" = 'link' AND t."distributionId" IS NULL))::INT AS "count"`
        )
      )[0].count;

    expect(await emptyLinkRows()).toBeGreaterThan(0);
    for (let deploy = 0; deploy < 12 && (await emptyLinkRows()) > 0; deploy++) {
      await cutOffRun();
    }

    expect(await emptyLinkRows()).toBe(0);
    // Taken up again from scratch, for the test below.
    await client.query(`UPDATE "Response" SET "distributionId" = NULL`);
    await client.query(`UPDATE "Display" SET "distributionId" = NULL`);
    await client.query(`UPDATE "SurveyInvite" SET "distributionId" = NULL`);
  });

  test("points every row of a link survey at its Survey link, leaves app surveys empty, and reruns as a no-op", async () => {
    // A response already made through another Link keeps it.
    const otherLink = "cotherlink00000000000001";
    await client.query(
      `INSERT INTO "Distribution" ("id", "updated_at", "name", "type", "status", "surveyId", "workspaceId")
       VALUES ($1, now(), 'Newsletter', 'link', 'active', 's_link', 'ws_a')`,
      [otherLink]
    );
    await client.query(`UPDATE "Response" SET "distributionId" = $1 WHERE "id" = 'r000004'`, [otherLink]);

    await runBackfill();
    await runBackfill();

    const link = await surveyLinkOf("s_link");
    const other = await surveyLinkOf("s_other");
    const perSurvey = LINK_RESPONSES / 4;
    expect(await attribution("Response")).toEqual(
      sortGroups([
        { surveyId: "s_app", distributionId: null, count: perSurvey },
        { surveyId: "s_link", distributionId: link, count: perSurvey - 1 },
        { surveyId: "s_link", distributionId: otherLink, count: 1 },
        { surveyId: "s_other", distributionId: other, count: perSurvey },
        { surveyId: "s_was_link", distributionId: null, count: perSurvey },
      ])
    );
    expect(await attribution("Display")).toEqual(
      sortGroups([
        { surveyId: "s_app", distributionId: null, count: perSurvey },
        { surveyId: "s_link", distributionId: link, count: perSurvey },
        { surveyId: "s_other", distributionId: other, count: perSurvey },
        { surveyId: "s_was_link", distributionId: null, count: perSurvey },
      ])
    );
    expect(await attribution("SurveyInvite")).toEqual(
      sortGroups([
        { surveyId: "s_link", distributionId: link, count: 1 },
        { surveyId: "s_other", distributionId: other, count: 1 },
      ])
    );
    // The rows are pointed at their Survey link, not edited: their own timestamps stay.
    expect(await rows(`SELECT 1 FROM "Response" WHERE "updated_at" <> '${UPDATED_AT}'`)).toHaveLength(0);
  });

  test("a Link with responses can't be deleted, its invites go with it, and its displays are kept", async () => {
    const link = await surveyLinkOf("s_other");
    await expect(client.query(`DELETE FROM "Distribution" WHERE "id" = $1`, [link])).rejects.toThrow(
      /Response_distributionId_fkey/
    );

    await client.query(`DELETE FROM "Response" WHERE "surveyId" = 's_other'`);
    await client.query(`DELETE FROM "Distribution" WHERE "id" = $1`, [link]);
    expect(await rows(`SELECT 1 FROM "SurveyInvite" WHERE "surveyId" = 's_other'`)).toHaveLength(0);
    expect(await attribution("Display")).toContainEqual({
      surveyId: "s_other",
      distributionId: null,
      count: LINK_RESPONSES / 4,
    });
  });

  test("deleting a survey removes its distributions and responses together", async () => {
    await client.query(`DELETE FROM "Survey" WHERE "id" = 's_link'`);
    expect(await rows(`SELECT 1 FROM "Distribution" WHERE "surveyId" = 's_link'`)).toHaveLength(0);
    expect(await rows(`SELECT 1 FROM "Response" WHERE "surveyId" = 's_link'`)).toHaveLength(0);
  });
});
