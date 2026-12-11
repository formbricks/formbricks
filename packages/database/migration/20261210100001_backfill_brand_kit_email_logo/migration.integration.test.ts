import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { getPgConnectionConfig } from "../../src/pg-connection-config";
import type { PrismaClient } from "../../src/prisma";
import { backfillBrandKitEmailLogo } from "./migration";

vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

/**
 * ENG-7911 (ADR 0099): every brand kit's email style starts empty, except the logo, which comes from the
 * organization's former email logo. The schema step and the backfill on a database shaped like the
 * previous release, each run twice. Opt-in against an isolated database, like the other migration
 * integration tests: each run works in a schema of its own and drops it.
 */
const databaseUrl = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;

const readSql = () =>
  readFile(path.resolve(__dirname, "..", "20261210100000_add_brand_kit_email", "migration.sql"), "utf8");

// The columns the migration reads and writes, as the previous release has them.
const SCHEMA = `
  CREATE TABLE "Organization" ("id" text PRIMARY KEY, "whitelabel" jsonb NOT NULL DEFAULT '{}');
  CREATE TABLE "BrandKit" (
    "id" text PRIMARY KEY,
    "organizationId" text NOT NULL REFERENCES "Organization"("id") ON DELETE CASCADE,
    "updated_at" timestamp(3) NOT NULL DEFAULT '2026-12-01 00:00:00'
  );
`;

const LOGO = "/storage/clws111111111111111111111/public/email--fid--1.png";

const SEED = `
  INSERT INTO "Organization" ("id", "whitelabel") VALUES
    ('org_logo', '{"logoUrl": "${LOGO}", "faviconUrl": "https://cdn.example.com/f.ico"}'),
    ('org_removed', '{"logoUrl": null, "hideLogo": true}'),
    ('org_removed_with_url', '{"logoUrl": "https://cdn.example.com/old.png", "hideLogo": true}'),
    ('org_default', '{}'),
    ('org_null_logo', '{"logoUrl": null}'),
    ('org_empty_logo', '{"logoUrl": ""}'),
    ('org_bad_logo', '{"logoUrl": "javascript:alert(1)"}'),
    ('org_padded_logo', '{"logoUrl": "  https://cdn.example.com/padded.png  "}');
  INSERT INTO "BrandKit" ("id", "organizationId") VALUES
    ('kit_logo_1', 'org_logo'), ('kit_logo_2', 'org_logo'),
    ('kit_removed', 'org_removed'), ('kit_removed_with_url', 'org_removed_with_url'),
    ('kit_default', 'org_default'), ('kit_null_logo', 'org_null_logo'),
    ('kit_empty_logo', 'org_empty_logo'), ('kit_bad_logo', 'org_bad_logo'),
    ('kit_padded_logo', 'org_padded_logo');
`;

describe.runIf(databaseUrl)("brand kit email logo backfill against PostgreSQL", () => {
  const schema = `brand_kit_email_${randomUUID().replaceAll("-", "")}`;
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
  const runBackfill = () =>
    prisma.$transaction((tx) => backfillBrandKitEmailLogo.run!({ prisma, tx }), { timeout: 60_000 });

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

  test("the schema step applies twice and leaves every kit without an email style", async () => {
    const sql = await readSql();
    await client.query(sql);
    await client.query(sql);

    expect(Object.values(await kits()).every((email) => email === null)).toBe(true);
  });

  test("an email logo reaches every kit of its organization; a removed one is none; colors stay unset", async () => {
    await runBackfill();

    expect(await kits()).toEqual({
      kit_logo_1: { logo: { type: "custom", url: LOGO } },
      kit_logo_2: { logo: { type: "custom", url: LOGO } },
      kit_removed: { logo: { type: "none" } },
      // A removal wins over a stored URL, as it did in the email.
      kit_removed_with_url: { logo: { type: "none" } },
      // The Formbricks logo stood in: the kit follows its survey logo now.
      kit_default: null,
      kit_null_logo: null,
      kit_empty_logo: null,
      // Not a URL the app would store: left to the survey logo.
      kit_bad_logo: null,
      // The previous endpoint stored a URL as sent, and the email rendered it padded: it carries over trimmed.
      kit_padded_logo: { logo: { type: "custom", url: "https://cdn.example.com/padded.png" } },
    });
    // A data backfill, not an edit: the kits' `updatedAt` is untouched, so no open editor's save is refused.
    const { rows } = await client.query(
      `SELECT "id" FROM "BrandKit" WHERE "updated_at" <> '2026-12-01 00:00:00'::timestamp(3)`
    );
    expect(rows).toEqual([]);
  });

  test("running it again changes nothing, also for a kit whose owner set its email style since", async () => {
    await client.query(`UPDATE "BrandKit" SET "email" = '{"brand": "#0f766e"}' WHERE "id" = 'kit_logo_2'`);
    const before = await kits();

    await runBackfill();

    expect(await kits()).toEqual(before);
  });
});
