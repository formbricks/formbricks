import {
  API_LOGO,
  BRAND_KIT_ORGANIZATION_LIMIT,
  COLUMN_LOGO,
  CSS,
  CSS_PREVIOUS,
  LOCKED_THEME,
  SCHEMA_6_2,
  SEED,
  SURVEYS,
  THEME,
  availableIn,
  client,
  databaseUrl,
  kitOfWorkspace,
  organizationDefault,
  rows,
  schema,
} from "./__mocks__/migration-integration-setup";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createBrandKits } from "../20261201130001_create_brand_kits/migration";
import type { PrismaClient } from "../../src/prisma";
import { backfillSurveyBrandKits } from "./migration";

const migrationDir = path.resolve(__dirname, "..");
const readSql = (name: string) => readFile(path.join(migrationDir, name, "migration.sql"), "utf8");

describe.runIf(databaseUrl)("brand kit upgrade against PostgreSQL", () => {
  let prisma: PrismaClient;
  const runCreateKits = () =>
    prisma.$transaction((tx) => createBrandKits.run!({ prisma, tx }), { timeout: 60_000 });
  const runBackfill = () => backfillSurveyBrandKits.run({ prisma, signal: new AbortController().signal });

  beforeAll(async () => {
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    await client.query(SCHEMA_6_2);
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

  test("the schema step applies twice and changes no row", async () => {
    const sql = await readSql("20261201130000_add_brand_kits");
    await client.query(sql);
    await client.query(sql);

    expect(await rows(`SELECT 1 FROM "BrandKit"`)).toHaveLength(0);
    expect(await rows(`SELECT 1 FROM "Workspace" WHERE "defaultBrandKitId" IS NOT NULL`)).toHaveLength(0);
    expect(await rows(`SELECT 1 FROM "Survey" WHERE "brandKitId" IS NOT NULL`)).toHaveLength(0);
  });

  test("each workspace's theme, logo and CSS become a kit named after it, available only there and its default", async () => {
    await runCreateKits();
    await runCreateKits();

    expect(await rows(`SELECT 1 FROM "BrandKit"`)).toHaveLength(
      8 + BRAND_KIT_ORGANIZATION_LIMIT + (BRAND_KIT_ORGANIZATION_LIMIT - 1)
    );
    const themed = await kitOfWorkspace("ws_themed");
    const { id: themedId, ...themedKit } = themed;
    expect(themedId).toMatch(/^[0-9a-z]+$/);
    expect(themedKit).toEqual({
      name: "Germany",
      organizationId: "org_multi",
      styling: THEME,
      logo: COLUMN_LOGO,
      customCss: CSS,
      customCssPrevious: CSS_PREVIOUS,
      faviconUrl: "https://cdn.example.com/favicon.ico",
      linkPreviewImageUrl: null,
      logoPlacement: "topLeft",
      availability: "workspaces",
    });
    expect(await availableIn(themed.id)).toEqual(["ws_themed"]);
  });

  test("the kit's lock is the workspace's old Allow survey-level styling", async () => {
    expect((await kitOfWorkspace("ws_locked")).styling).toEqual(LOCKED_THEME);
    expect((await kitOfWorkspace("ws_themed")).styling.allowStyleOverwrite).toBe(true);
  });

  test("the kit gets the logo link surveys show today: an API-set styling logo, else the workspace logo", async () => {
    const apiLogo = await kitOfWorkspace("ws_api_logo");
    expect(apiLogo.logo).toEqual(API_LOGO);
    // The styling is copied unchanged, the logo inside it included.
    expect(apiLogo.styling).toEqual({ ...THEME, logo: API_LOGO });

    // A styling logo without a url is not set: the workspace logo stays, and isLogoHidden still hides it.
    const hidden = await kitOfWorkspace("ws_hidden_logo");
    expect(hidden.logo).toEqual(COLUMN_LOGO);
    expect(hidden.styling.isLogoHidden).toBe(true);
  });

  test("a workspace without a theme gets a kit with the default styling and nothing else", async () => {
    expect(await kitOfWorkspace("ws_plain")).toMatchObject({
      name: "Plain",
      styling: { allowStyleOverwrite: true },
      logo: null,
      customCss: null,
      customCssPrevious: null,
      faviconUrl: null,
    });
  });

  test("kit names that would clash get a suffix, in workspace order", async () => {
    expect((await kitOfWorkspace("ws_long_z")).name).toBe("L".repeat(100));
    expect((await kitOfWorkspace("ws_long_1")).name).toBe(`${"L".repeat(96)} (2)`);
    expect((await kitOfWorkspace("ws_long_2")).name).toBe(`${"L".repeat(96)} (3)`);
  });

  // A later chunk, or a rerun, sees the names earlier ones took only through the database.
  test("a rerun names a new kit past the names already taken, and leaves unrelated names alone", async () => {
    await client.query(`INSERT INTO "BrandKit" ("id", "created_at", "updated_at", "name", "organizationId", "styling")
      VALUES ('kit_unrelated', now(), now(), 'Unrelated (7)', 'org_long', '{}')`);
    // Without the workspace triggers, as a workspace that existed before the schema step.
    await client.query("SET session_replication_role = replica");
    await client.query(
      `INSERT INTO "Workspace" ("id", "name", "organizationId") VALUES ('ws_long_3', repeat('L', 100) || ' three', 'org_long')`
    );
    await client.query("SET session_replication_role = DEFAULT");

    await runCreateKits();

    expect((await kitOfWorkspace("ws_long_3")).name).toBe(`${"L".repeat(96)} (4)`);
  });

  test("every organization with a workspace gets its oldest workspace's kit as the Organization default kit", async () => {
    expect(await organizationDefault("org_single")).toBe((await kitOfWorkspace("ws_plain")).id);
    // The oldest by created_at, though it is last by id.
    expect(await organizationDefault("org_big")).toBe(
      (await kitOfWorkspace(`ws_big_${BRAND_KIT_ORGANIZATION_LIMIT}`)).id
    );
    // Created together, so the lowest id breaks the tie.
    expect(await organizationDefault("org_multi")).toBe((await kitOfWorkspace("ws_api_logo")).id);
    expect(await organizationDefault("org_almost")).toBe((await kitOfWorkspace("ws_almost_001")).id);
    expect(await organizationDefault("org_long")).toBe((await kitOfWorkspace("ws_long_1")).id);
    // No workspace, so no kit to fall back to.
    expect(await organizationDefault("org_empty")).toBeNull();
  });

  test("every survey gets its workspace's kit, and a rerun changes nothing", async () => {
    await runBackfill();
    await runBackfill();

    expect(
      await rows(
        `SELECT s."id" FROM "Survey" s JOIN "Workspace" w ON w."id" = s."workspaceId"
         WHERE s."brandKitId" IS DISTINCT FROM w."defaultBrandKitId"`
      )
    ).toEqual([]);
    // Survey-level styling is untouched.
    expect(await rows(`SELECT 1 FROM "Survey" WHERE "styling" IS NOT NULL`)).toHaveLength(SURVEYS / 2);
  });

  // ENG-7675: every survey renders as it did on 6.2. The survey look resolver is a pure function of the
  // survey's own styling and CSS (untouched) and of the theme, lock, logo, CSS and favicon it used to read
  // from the workspace and organization and now reads from the survey's kit. The 6.2 columns are still in
  // the database (ignored by Prisma), so each survey's kit is compared with them directly.
  test("every survey's kit holds exactly the look its workspace gave it on 6.2", async () => {
    const changed = await rows<{ id: string }>(
      `SELECT s."id" FROM "Survey" s
         JOIN "Workspace" w ON w."id" = s."workspaceId"
         JOIN "Organization" o ON o."id" = w."organizationId"
         JOIN "BrandKit" k ON k."id" = s."brandKitId"
       WHERE k."styling" IS DISTINCT FROM w."styling"
          OR k."customCss" IS DISTINCT FROM w."customCss"
          OR k."customCssPrevious" IS DISTINCT FROM w."customCssPrevious"
          OR k."logo" IS DISTINCT FROM (
               CASE WHEN coalesce(w."styling"->'logo'->>'url', '') <> '' THEN w."styling"->'logo' ELSE w."logo" END)
          OR k."faviconUrl" IS DISTINCT FROM (o."whitelabel"->>'faviconUrl')
          OR k."linkPreviewImageUrl" IS NOT NULL
          OR k."logoPlacement" <> 'topLeft'`
    );

    expect(changed).toEqual([]);
    expect(await rows(`SELECT 1 FROM "Survey" WHERE "brandKitId" IS NOT NULL`)).toHaveLength(SURVEYS);
  });

  test("the last step makes the kit columns required, and applies twice", async () => {
    const sql = await readSql("20261201130003_require_brand_kits");
    await client.query(sql);
    await client.query(sql);

    await expect(
      client.query(`UPDATE "Survey" SET "brandKitId" = NULL WHERE "id" = 's000001'`)
    ).rejects.toThrow(/null value/);
    await expect(
      client.query(`UPDATE "Workspace" SET "defaultBrandKitId" = NULL WHERE "id" = 'ws_plain'`)
    ).rejects.toThrow(/null value/);
    await expect(
      client.query(`UPDATE "Survey" SET "brandKitId" = 'no_such_kit' WHERE "id" = 's000001'`)
    ).rejects.toThrow(/foreign key/);
    const invalid = await rows(
      `SELECT conname FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
       WHERE n.nspname = $1 AND NOT c.convalidated`,
      [schema]
    );
    expect(invalid).toEqual([]);
  });
});
