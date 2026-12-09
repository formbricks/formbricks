-- ENG-7661 (ADR-0068): project brand kits into SpiceDB through the existing outbox, and queue every
-- existing kit so the normal outbox delivery copies it into SpiceDB.
--
-- This file must sort AFTER the brand kit upgrade (20261201130000_add_brand_kits through
-- 20261201130003_require_brand_kits): the kits that upgrade creates, one per workspace, are queued at the
-- end of this file.
--
-- This release upgrades in a maintenance window, with no rolling-upgrade fallback: stop writers, run the
-- migrations, run `formbricks-authzed upgrade prepare`, restart. `upgrade prepare` applies the schema that
-- defines `brand_kit` and then drains the outbox, so this migration has to have queued its rows first.
-- Nothing of the previous release may deliver the outbox meanwhile; it would skip the new target type
-- (ENG-7153).
--
-- Events, and the reconciler each lands in (apps/web/lib/authzed/brand-kit.ts):
--
--   BrandKit insert, delete, organizationId or availability change -> `brand_kit` (id)
--   BrandKitWorkspace insert, delete, either key changed           -> `brand_kit` (brandKitId)
--
-- A new workspace needs nothing of its own: the brand kit triggers of 20261201130000_add_brand_kits
-- insert its fresh kit, or add it to the Organization default kit's workspaces, and those rows queue
-- their events here. A kit available in all workspaces reaches it through its organization, with no edge.
--
-- `enqueue_authzed_projection` is re-declared whole from 20261126120000_add_dashboard_page_team_limited.
-- The only change is its DELETE classification; the grant classifier is not re-declared, and the other
-- triggers behave exactly as before.
--
-- Grant or revocation, per event (a revocation arms the freshness guard until it is delivered, so the
-- unsafe mistake is calling a narrowing a grant; calling a widening a revocation only costs latency):
--
--   * BrandKit INSERT: grant. New edges only.
--   * BrandKit DELETE: not a revocation, like a dashboard: every kit decision resolves the kit's row in
--     PostgreSQL first and denies once it is gone.
--   * BrandKit availability or organizationId change: revocation (the grant classifier's ELSE false).
--     All -> selected workspaces takes the kit from every other workspace; selected -> all only widens,
--     but is classified as the narrowing the column can be, like `Team.dashboardLimited`.
--   * BrandKitWorkspace INSERT: grant. A selected workspace only adds an edge.
--   * BrandKitWorkspace DELETE: revocation while the kit exists and is still limited to selected
--     workspaces; not one once the kit is gone or available in all workspaces. Checked at statement end.
--
-- The app must already know the `brand_kit` outbox target type when this runs (outbox-types.ts ships in
-- the same release).

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION enqueue_authzed_projection()
RETURNS trigger AS $$
DECLARE
  source jsonb;
  previous_source jsonb;
  is_revocation boolean;
  target_type text := TG_ARGV[0];
  primary_field text := TG_ARGV[1];
  secondary_field text := NULLIF(TG_ARGV[2], '');
BEGIN
  source := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;

  -- A relationship source can move from one logical pair to another. Reconcile the old pair as a
  -- revocation before reconciling the current pair; otherwise the old edge is no longer discoverable
  -- from PostgreSQL and could survive with stale access.
  IF TG_OP = 'UPDATE' THEN
    previous_source := to_jsonb(OLD);
    IF previous_source ->> primary_field IS DISTINCT FROM source ->> primary_field
      OR (
        secondary_field IS NOT NULL
        AND previous_source ->> secondary_field IS DISTINCT FROM source ->> secondary_field
      )
    THEN
      INSERT INTO "AuthzedProjectionOutbox" (
        "id",
        "targetType",
        "primaryId",
        "secondaryId",
        "isRevocation",
        "updatedAt"
      ) VALUES (
        gen_random_uuid()::text,
        target_type,
        previous_source ->> primary_field,
        CASE WHEN secondary_field IS NULL THEN NULL ELSE previous_source ->> secondary_field END,
        true,
        NOW()
      );
    END IF;
  END IF;

  is_revocation := CASE
    -- ADR-0060: a page's team limit, and a team's first dashboard selection (the `team` event of
    -- TeamDashboard), narrow who reads; see the classification table at the top of this file.
    WHEN TG_OP = 'INSERT' THEN
      TG_TABLE_NAME = 'DashboardPageTeam'
      OR (TG_TABLE_NAME = 'TeamDashboard' AND target_type = 'team')
    -- A deleted survey, dashboard, page or brand kit is not a revocation: every decision about one
    -- resolves its row first and denies once it is gone, so leftover edges grant nothing and are hygiene
    -- for the projector. Counting it would let deleting a workspace with many of them arm the freshness
    -- guard.
    WHEN TG_OP = 'DELETE' THEN CASE
      WHEN TG_TABLE_NAME IN ('Survey', 'Dashboard', 'DashboardPage', 'BrandKit') THEN false
      -- ADR-0068: removing a workspace from a kit takes the kit from that workspace while the kit is
      -- still limited to selected workspaces. Once the kit is gone (deleted with its rows) or available
      -- in all workspaces, the removed edge grants nothing more than what remains.
      WHEN TG_TABLE_NAME = 'BrandKitWorkspace' THEN
        EXISTS (
          SELECT 1 FROM "BrandKit"
          WHERE id = source ->> 'brandKitId' AND "availability" = 'workspaces'
        )
      -- Removing a page limit narrows while the page stays limited: another limit stays on it, or it
      -- is limited to no team (`teamLimited`), so the removed team's viewers lose it and nobody gains it.
      WHEN TG_TABLE_NAME = 'DashboardPageTeam' THEN
        EXISTS (SELECT 1 FROM "DashboardPageTeam" WHERE "pageId" = source ->> 'pageId')
        OR EXISTS (SELECT 1 FROM "DashboardPage" WHERE id = source ->> 'pageId' AND "teamLimited")
      -- Removing a selection takes the dashboard from the team's viewers while the dashboard exists;
      -- removing the team's last selection only ever lifts its limit.
      WHEN TG_TABLE_NAME = 'TeamDashboard' THEN
        target_type = 'dashboard'
        AND EXISTS (SELECT 1 FROM "Dashboard" WHERE id = source ->> 'dashboardId')
      ELSE true
    END
    ELSE NOT authzed_projection_is_grant(target_type, previous_source, source)
  END;

  INSERT INTO "AuthzedProjectionOutbox" (
    "id",
    "targetType",
    "primaryId",
    "secondaryId",
    "isRevocation",
    "updatedAt"
  ) VALUES (
    gen_random_uuid()::text,
    target_type,
    source ->> primary_field,
    CASE WHEN secondary_field IS NULL THEN NULL ELSE source ->> secondary_field END,
    is_revocation,
    NOW()
  );

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$ LANGUAGE plpgsql;


DROP TRIGGER IF EXISTS "authzed_projection_brand_kit" ON "BrandKit";
CREATE TRIGGER "authzed_projection_brand_kit"
AFTER INSERT OR DELETE ON "BrandKit"
FOR EACH ROW EXECUTE FUNCTION enqueue_authzed_projection('brand_kit', 'id', '');

-- Two triggers, because a DELETE trigger's WHEN can't name NEW. An organization move is re-pointed as
-- well: the old organization's administrators lose the kit.
DROP TRIGGER IF EXISTS "authzed_projection_brand_kit_access" ON "BrandKit";
CREATE TRIGGER "authzed_projection_brand_kit_access"
AFTER UPDATE OF "organizationId", "availability" ON "BrandKit"
FOR EACH ROW WHEN (
  OLD."organizationId" IS DISTINCT FROM NEW."organizationId"
  OR OLD."availability" IS DISTINCT FROM NEW."availability"
)
EXECUTE FUNCTION enqueue_authzed_projection('brand_kit', 'id', '');

DROP TRIGGER IF EXISTS "authzed_projection_brand_kit_workspace" ON "BrandKitWorkspace";
CREATE TRIGGER "authzed_projection_brand_kit_workspace"
AFTER INSERT OR DELETE OR UPDATE OF "brandKitId", "workspaceId" ON "BrandKitWorkspace"
FOR EACH ROW EXECUTE FUNCTION enqueue_authzed_projection('brand_kit', 'brandKitId', '');

-- Queue the initial projection of every existing kit, those the upgrade created included. Grants: until
-- delivered, a kit has no edges and is usable nowhere, which fails closed. In the same transaction as the
-- triggers, so a kit written while this runs is either queued here or by its trigger.
INSERT INTO "AuthzedProjectionOutbox" ("id", "targetType", "primaryId", "isRevocation", "updatedAt")
SELECT gen_random_uuid()::text, 'brand_kit', "id", false, NOW() FROM "BrandKit";

COMMIT;
