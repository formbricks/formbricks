-- ENG-7660: brand kits, schema step (ADR-0067). An organization has brand kits; every survey stores its
-- kit, every workspace its Workspace default kit, and an organization may store an Organization default
-- kit. This file only adds the shape: `20261201130001_create_brand_kits` turns each workspace's theme,
-- logo and CSS into a kit, `20261201130002_backfill_survey_brand_kits` gives every survey its workspace's
-- kit, and `20261201130003_require_brand_kits` makes both columns required.
--
-- Brand kits ship in a maintenance window (no writer of the previous release runs meanwhile), but the
-- file still follows the online rules: the new columns on existing tables are nullable with no default,
-- and their foreign keys are added NOT VALID, so nothing scans a table while this file holds its locks.
-- The indexes on "Survey"."brandKitId" and "Workspace"."defaultBrandKitId" are built concurrently
-- afterwards (ONLINE_INDEXES).
--
-- The old workspace columns "styling", "logo", "customCss" and "customCssPrevious" stay, unread, for
-- one release: the app reads and writes the kit.
--
-- Two triggers give a row its kit when the writer leaves it out, so every writer (the app, seeds,
-- scripts) gets the same rule:
--  - `brand_kit_workspace_default`: a new workspace gets the Organization default kit or, when there is
--    none, a fresh kit named after it with Formbricks' default styling. `brand_kit_workspace_available`
--    then adds the workspace to its default kit's availability when the kit is limited to workspaces.
--  - `brand_kit_survey_default`: a new survey gets its workspace's default kit.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  CREATE TYPE "BrandKitAvailability" AS ENUM ('all', 'workspaces');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  CREATE TYPE "BrandKitLogoPlacement" AS ENUM ('topLeft', 'topCenter', 'topRight', 'card');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "BrandKit" (
    "id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "name" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "styling" JSONB NOT NULL DEFAULT '{"allowStyleOverwrite":true}',
    "logo" JSONB,
    "customCss" JSONB,
    "customCssPrevious" JSONB,
    "faviconUrl" TEXT,
    "linkPreviewImageUrl" TEXT,
    "logoPlacement" "BrandKitLogoPlacement" NOT NULL DEFAULT 'topLeft',
    "availability" "BrandKitAvailability" NOT NULL DEFAULT 'all',

    CONSTRAINT "BrandKit_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "BrandKitWorkspace" (
    "brandKitId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,

    CONSTRAINT "BrandKitWorkspace_pkey" PRIMARY KEY ("brandKitId","workspaceId")
);

-- The tables are new and empty, so plain index builds block nothing.
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX IF NOT EXISTS "BrandKit_organizationId_name_key" ON "BrandKit"("organizationId", "name");
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "BrandKitWorkspace_workspaceId_idx" ON "BrandKitWorkspace"("workspaceId");

-- The tables are new and empty: there is nothing to validate.
DO $$
BEGIN
  ALTER TABLE "BrandKit" ADD CONSTRAINT "BrandKit_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "BrandKitWorkspace" ADD CONSTRAINT "BrandKitWorkspace_brandKitId_fkey" FOREIGN KEY ("brandKitId") REFERENCES "BrandKit"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "BrandKitWorkspace" ADD CONSTRAINT "BrandKitWorkspace_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Organization: the Organization default kit. Small table, but the same rule as the others.
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "defaultBrandKitId" TEXT;
-- Every value is NULL, so the unique index has nothing to check; the table is small.
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX IF NOT EXISTS "Organization_defaultBrandKitId_key" ON "Organization"("defaultBrandKitId");
-- NO ACTION, checked at the end of the statement: an organization delete removes its kits and the
-- rows pointing at them together, while deleting a kit still in use fails.
DO $$
BEGIN
  ALTER TABLE "Organization" ADD CONSTRAINT "Organization_defaultBrandKitId_fkey" FOREIGN KEY ("defaultBrandKitId") REFERENCES "BrandKit"("id") ON DELETE NO ACTION ON UPDATE CASCADE NOT VALID;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Workspace: the Workspace default kit.
ALTER TABLE "Workspace" ADD COLUMN IF NOT EXISTS "defaultBrandKitId" TEXT;
DO $$
BEGIN
  ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_defaultBrandKitId_fkey" FOREIGN KEY ("defaultBrandKitId") REFERENCES "BrandKit"("id") ON DELETE NO ACTION ON UPDATE CASCADE NOT VALID;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Survey: its kit.
ALTER TABLE "Survey" ADD COLUMN IF NOT EXISTS "brandKitId" TEXT;
DO $$
BEGIN
  ALTER TABLE "Survey" ADD CONSTRAINT "Survey_brandKitId_fkey" FOREIGN KEY ("brandKitId") REFERENCES "BrandKit"("id") ON DELETE NO ACTION ON UPDATE CASCADE NOT VALID;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- A kit name not yet taken in the organization: `base` cut to 100 characters, or with " (2)", " (3)"…
-- when that is taken. The upgrade names kits the same way (`nameBrandKits`).
CREATE OR REPLACE FUNCTION brand_kit_free_name(organization_id TEXT, base TEXT) RETURNS TEXT
LANGUAGE plpgsql AS $$
DECLARE
  cut TEXT := btrim(left(base, 100));
  candidate TEXT;
  suffix TEXT;
  n INT := 2;
BEGIN
  IF cut = '' THEN
    cut := 'Brand kit';
  END IF;
  candidate := cut;
  WHILE EXISTS (SELECT 1 FROM "BrandKit" WHERE "organizationId" = organization_id AND "name" = candidate) LOOP
    suffix := ' (' || n || ')';
    candidate := btrim(left(cut, 100 - length(suffix))) || suffix;
    n := n + 1;
  END LOOP;
  RETURN candidate;
END;
$$;

-- A new workspace without a default kit gets the Organization default kit, or a fresh kit. The fresh kit
-- has the styling `createWorkspace` gave a new workspace before kits (page font on), the organization's
-- favicon like every upgraded kit, and is limited to the new workspace. Its id has the shape of the app's
-- cuids (the API validates ids as cuid2). The organization row is locked FOR NO KEY UPDATE, as
-- `createWorkspace` does, so two creates cannot pick the same free name.
CREATE OR REPLACE FUNCTION brand_kit_workspace_default() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  organization_default TEXT;
  favicon TEXT;
BEGIN
  IF NEW."defaultBrandKitId" IS NOT NULL THEN
    RETURN NEW;
  END IF;
  SELECT o."defaultBrandKitId", NULLIF(o."whitelabel"->>'faviconUrl', '')
    INTO organization_default, favicon
    FROM "Organization" o WHERE o."id" = NEW."organizationId"
    FOR NO KEY UPDATE;
  IF organization_default IS NOT NULL THEN
    NEW."defaultBrandKitId" := organization_default;
    RETURN NEW;
  END IF;
  NEW."defaultBrandKitId" := 'c' || left(replace(gen_random_uuid()::TEXT, '-', ''), 24);
  INSERT INTO "BrandKit" ("id", "created_at", "updated_at", "name", "organizationId", "styling", "faviconUrl", "availability")
  VALUES (
    NEW."defaultBrandKitId", now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC',
    brand_kit_free_name(NEW."organizationId", NEW."name"), NEW."organizationId",
    '{"allowStyleOverwrite": true, "pageFont": true}'::JSONB, favicon, 'workspaces'
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS brand_kit_workspace_default ON "Workspace";
CREATE TRIGGER brand_kit_workspace_default BEFORE INSERT ON "Workspace"
  FOR EACH ROW EXECUTE FUNCTION brand_kit_workspace_default();

-- After the insert, so the workspace row exists for the join table's foreign key.
CREATE OR REPLACE FUNCTION brand_kit_workspace_available() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "BrandKitWorkspace" ("brandKitId", "workspaceId")
  SELECT k."id", NEW."id" FROM "BrandKit" k
  WHERE k."id" = NEW."defaultBrandKitId" AND k."availability" = 'workspaces'
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS brand_kit_workspace_available ON "Workspace";
CREATE TRIGGER brand_kit_workspace_available AFTER INSERT ON "Workspace"
  FOR EACH ROW EXECUTE FUNCTION brand_kit_workspace_available();

-- A new survey without a kit gets its workspace's default kit.
CREATE OR REPLACE FUNCTION brand_kit_survey_default() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."brandKitId" IS NULL THEN
    SELECT w."defaultBrandKitId" INTO NEW."brandKitId" FROM "Workspace" w WHERE w."id" = NEW."workspaceId";
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS brand_kit_survey_default ON "Survey";
CREATE TRIGGER brand_kit_survey_default BEFORE INSERT ON "Survey"
  FOR EACH ROW EXECUTE FUNCTION brand_kit_survey_default();

COMMIT;
