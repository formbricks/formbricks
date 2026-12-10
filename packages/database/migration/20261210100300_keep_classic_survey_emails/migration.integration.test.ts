import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { getPgConnectionConfig } from "../../src/pg-connection-config";
import type { PrismaClient } from "../../src/prisma";
import { keepClassicSurveyEmails } from "./migration";

vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

/**
 * ADR 0098 update: every brand kit that exists at the upgrade keeps its survey's follow-ups and verification
 * email in Formbricks' look (`email.styleSurveyEmails: false`) until an owner switches the style on. Run twice
 * on a database shaped like the previous release. Opt-in against an isolated database, like the other
 * migration integration tests: each run works in a schema of its own and drops it.
 */
const databaseUrl = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;

// The columns the migration reads and writes, as the previous release has them.
const SCHEMA = `
  CREATE TABLE "BrandKit" (
    "id" text PRIMARY KEY,
    "email" jsonb,
    "updated_at" timestamp(3) NOT NULL DEFAULT '2026-12-01 00:00:00'
  );
`;

const SEED = `
  INSERT INTO "BrandKit" ("id", "email") VALUES
    ('kit_no_style', NULL),
    ('kit_logo', '{"logo": {"type": "none"}}'),
    ('kit_styled', '{"brand": "#0f766e", "footer": "<p>Acme</p>"}'),
    ('kit_switched_on', '{"brand": "#0f766e", "styleSurveyEmails": true}'),
    ('kit_switch_null', '{"styleSurveyEmails": null}');
`;

describe.runIf(databaseUrl)("keep classic survey emails against PostgreSQL", () => {
  const schema = `classic_survey_emails_${randomUUID().replaceAll("-", "")}`;
  const client = new Client(databaseUrl ? getPgConnectionConfig(databaseUrl) : undefined);
  let prisma: PrismaClient;

  const kits = async () =>
    Object.fromEntries(
      (
        await client.query<{ id: string; email: unknown }>(
          `SELECT "id", "email" FROM "BrandKit" ORDER BY "id"`
        )
      ).rows.map(({ id, email }) => [id, email])
    );
  const run = () =>
    prisma.$transaction((tx) => keepClassicSurveyEmails.run!({ prisma, tx }), { timeout: 60_000 });

  beforeAll(async () => {
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    await client.query(SCHEMA);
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

  test("switches survey emails off on every kit that names no choice, keeping the rest of its style", async () => {
    await run();

    expect(await kits()).toEqual({
      kit_no_style: { styleSurveyEmails: false },
      kit_logo: { logo: { type: "none" }, styleSurveyEmails: false },
      kit_styled: { brand: "#0f766e", footer: "<p>Acme</p>", styleSurveyEmails: false },
      // A kit that already names a choice keeps it.
      kit_switched_on: { brand: "#0f766e", styleSurveyEmails: true },
      kit_switch_null: { styleSurveyEmails: null },
    });
    // A data backfill, not an edit: the kits' `updatedAt` is untouched, so no open editor's save is refused.
    const { rows } = await client.query(
      `SELECT "id" FROM "BrandKit" WHERE "updated_at" <> '2026-12-01 00:00:00'::timestamp(3)`
    );
    expect(rows).toEqual([]);
  });

  test("running it again changes nothing, also for a kit whose owner switched the style on since", async () => {
    await client.query(
      `UPDATE "BrandKit" SET "email" = '{"styleSurveyEmails": true}' WHERE "id" = 'kit_no_style'`
    );
    const before = await kits();

    await run();

    expect(await kits()).toEqual(before);
  });
});
