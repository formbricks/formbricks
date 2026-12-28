import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { vi } from "vitest";
import { getPgConnectionConfig } from "../../../src/pg-connection-config";

vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

/**
 * ENG-7660: the whole brand-kit upgrade (schema step, a kit per workspace, every survey's kit, the
 * required columns) on a database shaped like 6.2, then the triggers that give new workspaces and surveys
 * their kit. Opt-in against an isolated database, like the other migration integration tests: each run
 * works in a schema of its own and drops it.
 */
export const databaseUrl = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;

// The 6.2 shape of the tables the migration touches, as Prisma created them.
export const SCHEMA_6_2 = `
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

export const THEME = {
  allowStyleOverwrite: true,
  brandColor: { light: "#0f766e" },
  cardBackgroundColor: { light: "#ffffff", dark: "#111111" },
  // Fields ENG-7488 lists as unused: copied unchanged.
  isDarkModeEnabled: false,
  fontFamily: "Inter",
};
export const LOCKED_THEME = { allowStyleOverwrite: false, brandColor: { light: "#b91c1c" } };
export const API_LOGO = { url: "https://cdn.example.com/api-logo.png", bgColor: "#000000" };
export const COLUMN_LOGO = { url: "https://cdn.example.com/column-logo.png" };
export const CSS = {
  light: ".a{}",
  dark: ".b{}",
  compiled: { light: ".a{}", dark: ".b{}" },
  processorVersion: 1,
};
export const CSS_PREVIOUS = { light: ".old{}", dark: "", processorVersion: 1 };

export const SURVEYS = 2_500;

// The app's `BRAND_KIT_ORGANIZATION_LIMIT`.
export const BRAND_KIT_ORGANIZATION_LIMIT = 100;

export const SEED = `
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
export const schema = `brand_kits_${randomUUID().replaceAll("-", "")}`;
export const client = new Client(databaseUrl ? getPgConnectionConfig(databaseUrl) : undefined);

export const rows = async <T extends Record<string, unknown>>(sql: string, values: unknown[] = []) =>
  (await client.query<T>(sql, values)).rows;
export const kitOfWorkspace = async (workspaceId: string) =>
  (
    await rows<TKitRow>(
      `SELECT k."id", k."name", k."organizationId", k."styling", k."logo", k."customCss", k."customCssPrevious",
                k."faviconUrl", k."linkPreviewImageUrl", k."logoPlacement"::text AS "logoPlacement",
                k."availability"::text AS "availability"
         FROM "BrandKit" k JOIN "Workspace" w ON w."defaultBrandKitId" = k."id" WHERE w."id" = $1`,
      [workspaceId]
    )
  )[0];
export const availableIn = async (kitId: string) =>
  (
    await rows<{ workspaceId: string }>(
      `SELECT "workspaceId" FROM "BrandKitWorkspace" WHERE "brandKitId" = $1 ORDER BY "workspaceId"`,
      [kitId]
    )
  ).map((row) => row.workspaceId);
export const organizationDefault = async (organizationId: string) =>
  (
    await rows<{ defaultBrandKitId: string | null }>(
      `SELECT "defaultBrandKitId" FROM "Organization" WHERE "id" = $1`,
      [organizationId]
    )
  )[0].defaultBrandKitId;
