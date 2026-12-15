import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createBrandKits } from "../20261201130001_create_brand_kits/migration";
import { getPgConnectionConfig } from "../../src/pg-connection-config";
import type { PrismaClient } from "../../src/prisma";
import { backfillSurveyBrandKits } from "./migration";

vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

/**
 * ENG-7660: the whole brand-kit upgrade (schema step, a kit per workspace, every survey's kit, the
 * required columns) on a database shaped like 6.2, then the triggers that give new workspaces and surveys
 * their kit. Opt-in against an isolated database, like the other migration integration tests: each run
 * works in a schema of its own and drops it.
 */
const databaseUrl = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;

const migrationDir = path.resolve(__dirname, "..");
const readSql = (name: string) => readFile(path.join(migrationDir, name, "migration.sql"), "utf8");

// The 6.2 shape of the tables the migration touches, as Prisma created them.
const SCHEMA_6_2 = `
  CREATE TABLE "Organization" (
    "id" text PRIMARY KEY, "name" text NOT NULL, "whitelabel" jsonb NOT NULL DEFAULT '{}'
  );
  CREATE TABLE "Workspace" (
    "id" text PRIMARY KEY, "created_at" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "name" text NOT NULL,
    "organizationId" text NOT NULL REFERENCES "Organization"("id") ON UPDATE CASCADE ON DELETE CASCADE,
    "styling" jsonb NOT NULL DEFAULT '{"allowStyleOverwrite":true}', "logo" jsonb,
    "customCss" jsonb, "customCssPrevious" jsonb
  );
  CREATE UNIQUE INDEX "Workspace_organizationId_name_key" ON "Workspace"("organizationId", "name");
  CREATE TABLE "Survey" (
    "id" text PRIMARY KEY, "name" text NOT NULL DEFAULT 'Survey',
    "workspaceId" text NOT NULL REFERENCES "Workspace"("id") ON UPDATE CASCADE ON DELETE CASCADE,
    "styling" jsonb
  );
`;

const THEME = {
  allowStyleOverwrite: true,
  brandColor: { light: "#0f766e" },
  cardBackgroundColor: { light: "#ffffff", dark: "#111111" },
  // Fields ENG-7488 lists as unused: copied unchanged.
  isDarkModeEnabled: false,
  fontFamily: "Inter",
};
const LOCKED_THEME = { allowStyleOverwrite: false, brandColor: { light: "#b91c1c" } };
const API_LOGO = { url: "https://cdn.example.com/api-logo.png", bgColor: "#000000" };
const COLUMN_LOGO = { url: "https://cdn.example.com/column-logo.png" };
const CSS = { light: ".a{}", dark: ".b{}", compiled: { light: ".a{}", dark: ".b{}" }, processorVersion: 1 };
const CSS_PREVIOUS = { light: ".old{}", dark: "", processorVersion: 1 };

const SURVEYS = 2_500;

// The app's `BRAND_KIT_ORGANIZATION_LIMIT`.
const BRAND_KIT_ORGANIZATION_LIMIT = 100;

const SEED = `
  INSERT INTO "Organization" ("id", "name", "whitelabel") VALUES
    ('org_multi', 'Electrolux', '{"logoUrl": "https://cdn.example.com/email.png", "faviconUrl": "https://cdn.example.com/favicon.ico"}'),
    ('org_single', 'Solo', '{}'),
    ('org_long', 'Long names', '{}'),
    ('org_empty', 'No workspaces', '{}'),
    ('org_big', 'At the kit limit', '{}'),
    ('org_almost', 'One under the kit limit', '{}');
  INSERT INTO "Workspace" ("id", "name", "organizationId", "styling", "logo", "customCss", "customCssPrevious") VALUES
    ('ws_themed', 'Germany', 'org_multi', '${JSON.stringify(THEME)}', '${JSON.stringify(COLUMN_LOGO)}', '${JSON.stringify(CSS)}', '${JSON.stringify(CSS_PREVIOUS)}'),
    ('ws_locked', 'Sweden', 'org_multi', '${JSON.stringify(LOCKED_THEME)}', NULL, NULL, NULL),
    ('ws_api_logo', 'Austria', 'org_multi', '${JSON.stringify({ ...THEME, logo: API_LOGO })}', '${JSON.stringify(COLUMN_LOGO)}', NULL, NULL),
    ('ws_hidden_logo', 'France', 'org_multi', '${JSON.stringify({ allowStyleOverwrite: true, isLogoHidden: true, logo: { url: "" } })}', '${JSON.stringify(COLUMN_LOGO)}', NULL, NULL);
  -- A workspace that never set a theme keeps the column default.
  INSERT INTO "Workspace" ("id", "name", "organizationId") VALUES ('ws_plain', 'Plain', 'org_single');
  -- Longer than a kit name may be: two share their first 100 characters, a third is exactly those.
  INSERT INTO "Workspace" ("id", "name", "organizationId") VALUES
    ('ws_long_1', repeat('L', 100) || ' one', 'org_long'),
    ('ws_long_2', repeat('L', 100) || ' two', 'org_long'),
    ('ws_long_z', repeat('L', 100), 'org_long');
  -- Oldest first by created_at, so the order of the ids says nothing about which is the oldest.
  INSERT INTO "Workspace" ("id", "name", "organizationId", "created_at")
  SELECT 'ws_big_' || lpad(n::text, 3, '0'), 'Big ' || n, 'org_big', now() - make_interval(secs => n)
  FROM generate_series(1, ${BRAND_KIT_ORGANIZATION_LIMIT}) AS n;
  INSERT INTO "Workspace" ("id", "name", "organizationId")
  SELECT 'ws_almost_' || lpad(n::text, 3, '0'), 'Almost ' || n, 'org_almost'
  FROM generate_series(1, ${BRAND_KIT_ORGANIZATION_LIMIT - 1}) AS n;
  INSERT INTO "Survey" ("id", "workspaceId", "styling")
  SELECT 's' || lpad(n::text, 6, '0'),
    (ARRAY['ws_themed', 'ws_locked', 'ws_api_logo', 'ws_hidden_logo', 'ws_plain', 'ws_long_1'])[1 + n % 6],
    CASE WHEN n % 2 = 0 THEN '{"overwriteThemeStyling": true, "brandColor": {"light": "#123456"}}'::jsonb END
  FROM generate_series(1, ${SURVEYS}) AS n;
`;

type TKitRow = {
  id: string;
  name: string;
  organizationId: string;
  styling: Record<string, unknown>;
  logo: Record<string, unknown> | null;
  customCss: Record<string, unknown> | null;
  customCssPrevious: Record<string, unknown> | null;
  faviconUrl: string | null;
  linkPreviewImageUrl: string | null;
  logoPlacement: string;
  availability: string;
};

describe.runIf(databaseUrl)("brand kit upgrade against PostgreSQL", () => {
  const schema = `brand_kits_${randomUUID().replaceAll("-", "")}`;
  const client = new Client(databaseUrl ? getPgConnectionConfig(databaseUrl) : undefined);
  let prisma: PrismaClient;

  const rows = async <T extends Record<string, unknown>>(sql: string, values: unknown[] = []) =>
    (await client.query<T>(sql, values)).rows;
  const kitOfWorkspace = async (workspaceId: string) =>
    (
      await rows<TKitRow>(
        `SELECT k."id", k."name", k."organizationId", k."styling", k."logo", k."customCss", k."customCssPrevious",
                k."faviconUrl", k."linkPreviewImageUrl", k."logoPlacement"::text AS "logoPlacement",
                k."availability"::text AS "availability"
         FROM "BrandKit" k JOIN "Workspace" w ON w."defaultBrandKitId" = k."id" WHERE w."id" = $1`,
        [workspaceId]
      )
    )[0];
  const availableIn = async (kitId: string) =>
    (
      await rows<{ workspaceId: string }>(
        `SELECT "workspaceId" FROM "BrandKitWorkspace" WHERE "brandKitId" = $1 ORDER BY "workspaceId"`,
        [kitId]
      )
    ).map((row) => row.workspaceId);
  const organizationDefault = async (organizationId: string) =>
    (
      await rows<{ defaultBrandKitId: string | null }>(
        `SELECT "defaultBrandKitId" FROM "Organization" WHERE "id" = $1`,
        [organizationId]
      )
    )[0].defaultBrandKitId;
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

  test("a kit in use cannot be deleted", async () => {
    const kit = await kitOfWorkspace("ws_themed");
    await expect(client.query(`DELETE FROM "BrandKit" WHERE "id" = $1`, [kit.id])).rejects.toThrow(
      /foreign key/
    );
  });

  test("a new workspace gets the Organization default kit and is added to its availability", async () => {
    const kitId = await organizationDefault("org_single");
    await client.query(
      `INSERT INTO "Workspace" ("id", "name", "organizationId") VALUES ('ws_new_single', 'Second', 'org_single')`
    );

    expect((await kitOfWorkspace("ws_new_single")).id).toBe(kitId);
    expect(await availableIn(kitId!)).toEqual(["ws_new_single", "ws_plain"]);
  });

  test("a new workspace in an organization without a default kit gets a fresh kit with the default styling", async () => {
    // The upgrade gave it one; an organization without one is the case under test.
    await client.query(`UPDATE "Organization" SET "defaultBrandKitId" = NULL WHERE "id" = 'org_multi'`);
    await client.query(
      `INSERT INTO "Workspace" ("id", "name", "organizationId") VALUES ('ws_new_multi', 'Norway', 'org_multi')`
    );
    // Named after the workspace, with a suffix when a kit already has the name.
    await client.query(`UPDATE "BrandKit" SET "name" = 'Denmark' WHERE "id" = $1`, [
      (await kitOfWorkspace("ws_locked")).id,
    ]);
    await client.query(
      `INSERT INTO "Workspace" ("id", "name", "organizationId") VALUES ('ws_new_clash', 'Denmark', 'org_multi')`
    );

    const fresh = await kitOfWorkspace("ws_new_multi");
    expect(fresh.id).toMatch(/^[0-9a-z]{25}$/);
    expect(fresh).toMatchObject({
      name: "Norway",
      organizationId: "org_multi",
      styling: { allowStyleOverwrite: true, pageFont: true },
      logo: null,
      customCss: null,
      faviconUrl: "https://cdn.example.com/favicon.ico",
      availability: "workspaces",
    });
    expect(await availableIn(fresh.id)).toEqual(["ws_new_multi"]);
    expect((await kitOfWorkspace("ws_new_clash")).name).toBe("Denmark (2)");
    expect(await organizationDefault("org_multi")).toBeNull();
  });

  test("the trigger guards apply twice", async () => {
    const sql = await readSql("20261201150000_brand_kit_trigger_guards");
    await client.query(sql);
    await client.query(sql);

    // Resolved through the test schema's own table, so a same-named table in another schema can't match.
    const triggers = await client.query<{ tgname: string }>(
      `SELECT t."tgname" FROM pg_trigger t
       WHERE t."tgrelid" = format('%I.%I', $1::TEXT, 'BrandKitWorkspace')::regclass
         AND t."tgname" = 'brand_kit_workspace_same_organization'`,
      [schema]
    );
    expect(triggers.rows).toEqual([{ tgname: "brand_kit_workspace_same_organization" }]);
  });

  test("the retained files table applies twice and refuses a file of an unknown kit", async () => {
    const sql = await readSql("20261201160000_brand_kit_retained_files");
    await client.query(sql);
    await client.query(sql);

    const kit = (await kitOfWorkspace("ws_themed")).id;
    await client.query(
      `INSERT INTO "BrandKitRetainedFile" ("storageKey", "brandKitId") VALUES ('ws_gone/public/logo.png', $1)`,
      [kit]
    );
    await expect(
      client.query(
        `INSERT INTO "BrandKitRetainedFile" ("storageKey", "brandKitId") VALUES ('ws_gone/public/logo.png', 'missing')`
      )
    ).rejects.toThrow(/foreign key/);
    await client.query(`DELETE FROM "BrandKitRetainedFile" WHERE "brandKitId" = $1`, [kit]);
  });

  test("a selected workspace of another organization is refused", async () => {
    const kit = (await kitOfWorkspace("ws_themed")).id;
    await expect(
      client.query(`INSERT INTO "BrandKitWorkspace" ("brandKitId", "workspaceId") VALUES ($1, 'ws_plain')`, [
        kit,
      ])
    ).rejects.toThrow(/different organizations/);
    expect(await availableIn(kit)).toEqual(["ws_themed"]);
  });

  // The default kit is read and locked before the insert, so a narrowing that removes the kit from the
  // workspace after moving the default elsewhere can't let the survey commit with it.
  test("a new survey waits for a narrowing of its default kit, then takes the default that replaced it", async () => {
    const narrowed = (await kitOfWorkspace("ws_locked")).id;
    const replacement = (await kitOfWorkspace("ws_themed")).id;
    const narrowing = new Client(getPgConnectionConfig(databaseUrl!));
    await narrowing.connect();
    try {
      await narrowing.query(`SET search_path TO "${schema}"`);
      await narrowing.query("BEGIN");
      await narrowing.query(`SELECT 1 FROM "BrandKit" WHERE "id" = $1 FOR UPDATE`, [narrowed]);
      await narrowing.query(
        `INSERT INTO "BrandKitWorkspace" ("brandKitId", "workspaceId") VALUES ($1, 'ws_locked')`,
        [replacement]
      );
      await narrowing.query(`UPDATE "Workspace" SET "defaultBrandKitId" = $1 WHERE "id" = 'ws_locked'`, [
        replacement,
      ]);
      await narrowing.query(`DELETE FROM "BrandKitWorkspace" WHERE "brandKitId" = $1`, [narrowed]);

      const [{ pid }] = await rows<{ pid: number }>(`SELECT pg_backend_pid() AS "pid"`);
      const insert = client.query(
        `INSERT INTO "Survey" ("id", "workspaceId") VALUES ('s_waits', 'ws_locked')`
      );
      // Bounded wait for the insert to be blocked on a lock before the narrowing commits.
      const deadline = Date.now() + 10_000;
      for (;;) {
        // On the narrowing's connection: the test's own one is busy with the insert.
        const { rows: waitRows } = await narrowing.query<{ waiting: boolean }>(
          `SELECT wait_event_type = 'Lock' AS "waiting" FROM pg_stat_activity WHERE pid = $1`,
          [pid]
        );
        if (waitRows.some((row) => row.waiting)) break;
        if (Date.now() > deadline) throw new Error("the survey insert never waited for the kit lock");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await narrowing.query("COMMIT");
      await insert;
    } finally {
      await narrowing.query("ROLLBACK").catch(() => undefined);
      await narrowing.end();
    }

    const [survey] = await rows<{ brandKitId: string }>(
      `SELECT "brandKitId" FROM "Survey" WHERE "id" = 's_waits'`
    );
    expect(survey.brandKitId).toBe(replacement);
  });

  test("a new survey starts with its workspace's default kit", async () => {
    await client.query(`INSERT INTO "Survey" ("id", "workspaceId") VALUES ('s_new', 'ws_locked')`);
    const [survey] = await rows<{ brandKitId: string }>(
      `SELECT "brandKitId" FROM "Survey" WHERE "id" = 's_new'`
    );

    expect(survey.brandKitId).toBe((await kitOfWorkspace("ws_locked")).id);
  });

  test("a survey given a kit keeps it", async () => {
    const other = (await kitOfWorkspace("ws_themed")).id;
    await client.query(
      `INSERT INTO "Survey" ("id", "workspaceId", "brandKitId") VALUES ('s_kit', 'ws_locked', $1)`,
      [other]
    );
    const [survey] = await rows<{ brandKitId: string }>(
      `SELECT "brandKitId" FROM "Survey" WHERE "id" = 's_kit'`
    );

    expect(survey.brandKitId).toBe(other);
  });

  test("deleting an organization deletes its kits with its workspaces and surveys", async () => {
    await client.query(`DELETE FROM "Organization" WHERE "id" = 'org_single'`);

    expect(await rows(`SELECT 1 FROM "BrandKit" WHERE "organizationId" = 'org_single'`)).toHaveLength(0);
  });
});
