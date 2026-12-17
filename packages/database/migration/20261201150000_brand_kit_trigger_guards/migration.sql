-- ADR-0067/ADR-0068: two database guards for brand kits, after the brand kit upgrade
-- (20261201130000_add_brand_kits through 20261201140000_brand_kit_projection). Both only re-declare a
-- trigger function or add a trigger; no table or row changes.
--
-- 1. A new survey without a kit takes its workspace's default kit with a share lock on that kit
--    (`brand_kit_survey_default`, re-declared whole). A save that narrows the kit's availability holds
--    the kit row FOR UPDATE and refuses while a workspace it leaves still uses the kit; without this lock
--    the insert could read kit A as the default, the default could change to B and commit, the narrowing
--    could then remove A from the workspace (no committed survey, no default uses it), and the survey
--    would commit with a kit unavailable in its workspace. With it, the narrowing waits for the insert
--    and then sees its survey, exactly like a survey written with an explicit kit (`lockBrandKitForUse`).
--
-- 2. A selected workspace must belong to its kit's organization (`brand_kit_workspace_same_organization`).
--    The app checks this on every availability write; the trigger makes the database refuse a link
--    across organizations from any path, including the workspace triggers' own insert of a new
--    workspace into its default kit's availability.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- The default is read again once the kit is locked (each statement sees what committed meanwhile): if it
-- is still the locked kit, no narrowing can remove that kit from the workspace before this insert commits
-- (a narrowing refuses while the kit is the Workspace default kit, and one that starts now waits for the
-- lock); if the default moved on while this waited, the new default is locked the same way.
CREATE OR REPLACE FUNCTION brand_kit_survey_default() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  workspace_default TEXT;
BEGIN
  IF NEW."brandKitId" IS NOT NULL THEN
    RETURN NEW;
  END IF;
  SELECT w."defaultBrandKitId" INTO workspace_default FROM "Workspace" w WHERE w."id" = NEW."workspaceId";
  WHILE workspace_default IS NOT NULL LOOP
    PERFORM 1 FROM "BrandKit" k WHERE k."id" = workspace_default FOR SHARE;
    NEW."brandKitId" := workspace_default;
    SELECT w."defaultBrandKitId" INTO workspace_default FROM "Workspace" w WHERE w."id" = NEW."workspaceId";
    EXIT WHEN workspace_default IS NOT DISTINCT FROM NEW."brandKitId";
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION brand_kit_workspace_same_organization() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "BrandKit" k
    JOIN "Workspace" w ON w."id" = NEW."workspaceId" AND w."organizationId" = k."organizationId"
    WHERE k."id" = NEW."brandKitId"
  ) THEN
    RAISE EXCEPTION 'brand kit % and workspace % belong to different organizations',
      NEW."brandKitId", NEW."workspaceId"
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS brand_kit_workspace_same_organization ON "BrandKitWorkspace";
CREATE TRIGGER brand_kit_workspace_same_organization BEFORE INSERT OR UPDATE ON "BrandKitWorkspace"
  FOR EACH ROW EXECUTE FUNCTION brand_kit_workspace_same_organization();

COMMIT;
