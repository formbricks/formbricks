-- Survey collaborators (ENG-8430, ENG-8431): teams and members with Read or Write on a survey, projected
-- into SpiceDB through the existing outbox (ADR-0117), and removed for good by the database when they lose
-- the survey's workspace (ADR-0118).
--
-- This release upgrades in a maintenance window: stop writers, run the migrations, run
-- `formbricks-authzed upgrade prepare` (it applies the schema with `workspace_team` and drains the outbox
-- rows queued at the end of this file), restart.
--
-- One transaction, so the tables never exist without the triggers that guard them.
BEGIN;
SET LOCAL lock_timeout = '1s';

DO $$ BEGIN
  CREATE TYPE "SurveyCollaboratorPermission" AS ENUM ('read', 'write');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "SurveyTeamCollaborator" (
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "surveyId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "permission" "SurveyCollaboratorPermission" NOT NULL DEFAULT 'read',

    CONSTRAINT "SurveyTeamCollaborator_pkey" PRIMARY KEY ("surveyId","teamId"),
    CONSTRAINT "SurveyTeamCollaborator_surveyId_workspaceId_fkey" FOREIGN KEY ("surveyId", "workspaceId")
      REFERENCES "Survey"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE,
    -- ADR-0118: a team without access to the workspace can't be a collaborator there.
    CONSTRAINT "SurveyTeamCollaborator_workspaceId_teamId_fkey" FOREIGN KEY ("workspaceId", "teamId")
      REFERENCES "WorkspaceTeam"("workspaceId", "teamId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "SurveyUserCollaborator" (
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "surveyId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "permission" "SurveyCollaboratorPermission" NOT NULL DEFAULT 'read',

    CONSTRAINT "SurveyUserCollaborator_pkey" PRIMARY KEY ("surveyId","userId"),
    CONSTRAINT "SurveyUserCollaborator_surveyId_workspaceId_fkey" FOREIGN KEY ("surveyId", "workspaceId")
      REFERENCES "Survey"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SurveyUserCollaborator_userId_fkey" FOREIGN KEY ("userId")
      REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- New, empty tables: the builds lock nothing anyone uses.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "SurveyTeamCollaborator_workspaceId_teamId_idx"
  ON "SurveyTeamCollaborator"("workspaceId", "teamId");
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "SurveyUserCollaborator_userId_workspaceId_idx"
  ON "SurveyUserCollaborator"("userId", "workspaceId");

-- A member's route to a workspace (ADR-0118): being an organization Owner or Manager, or being a Member on
-- a team with access to it. Billing and Dashboard viewer have none, whatever their teams. `User.isActive`
-- is left out on purpose: deactivating a member is not a loss.
CREATE OR REPLACE FUNCTION survey_collaborator_has_route(member_id text, workspace_id text)
RETURNS boolean AS $$
  SELECT EXISTS (
    SELECT 1
    FROM "Workspace" w
    JOIN "Membership" m ON m."organizationId" = w."organizationId" AND m."userId" = member_id
    WHERE w.id = workspace_id
      AND (
        m.role IN ('owner', 'manager')
        OR (
          m.role = 'member'
          AND EXISTS (
            SELECT 1
            FROM "WorkspaceTeam" wt
            JOIN "TeamUser" tu ON tu."teamId" = wt."teamId"
            WHERE wt."workspaceId" = w.id AND tu."userId" = member_id
          )
        )
      )
  );
$$ LANGUAGE sql STABLE;

-- Serializes everything that ends or relies on a member's routes. Every route needs the member's
-- `Membership` row, so its row lock is the one point all of them meet: two transactions that each remove
-- one of the last two routes, and one that adds the member to a survey meanwhile, wait for each other.
-- After the wait, the next statement of a READ COMMITTED transaction sees what the other one committed.
-- Row locks rather than advisory ones, because one statement can touch thousands of members and advisory
-- locks are held in shared memory. NO KEY UPDATE doesn't block the foreign key checks of other tables.
-- Sorted, so two statements lock in one order.
CREATE OR REPLACE FUNCTION survey_collaborator_lock_members(member_ids text[]) RETURNS void AS $$
BEGIN
  PERFORM 1 FROM "Membership"
  WHERE "userId" = ANY(member_ids)
  ORDER BY "userId", "organizationId"
  FOR NO KEY UPDATE;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION survey_collaborator_remove_unrouted(member_ids text[]) RETURNS void AS $$
BEGIN
  IF COALESCE(cardinality(member_ids), 0) = 0 THEN
    RETURN;
  END IF;
  PERFORM survey_collaborator_lock_members(member_ids);
  DELETE FROM "SurveyUserCollaborator" c
  USING (
    SELECT DISTINCT "userId", "workspaceId"
    FROM "SurveyUserCollaborator"
    WHERE "userId" = ANY(member_ids)
  ) held
  WHERE c."userId" = held."userId"
    AND c."workspaceId" = held."workspaceId"
    AND NOT survey_collaborator_has_route(held."userId", held."workspaceId");
END;
$$ LANGUAGE plpgsql;

-- The four events that can end a route. Statement triggers, which also fire for a cascade's own delete.
-- Nothing re-keys these rows; a path that starts to must delete and insert, or extend these triggers.
CREATE OR REPLACE FUNCTION survey_collaborator_route_lost() RETURNS trigger AS $$
DECLARE
  member_ids text[];
BEGIN
  IF TG_TABLE_NAME = 'WorkspaceTeam' THEN
    SELECT array_agg(DISTINCT tu."userId") INTO member_ids
    FROM old_rows o JOIN "TeamUser" tu ON tu."teamId" = o."teamId";
  ELSE
    SELECT array_agg(DISTINCT o."userId") INTO member_ids FROM old_rows o;
  END IF;
  PERFORM survey_collaborator_remove_unrouted(member_ids);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION survey_collaborator_role_changed() RETURNS trigger AS $$
DECLARE
  member_ids text[];
BEGIN
  SELECT array_agg(DISTINCT o."userId") INTO member_ids
  FROM old_rows o
  JOIN new_rows n ON n."userId" = o."userId" AND n."organizationId" = o."organizationId"
  WHERE n.role IS DISTINCT FROM o.role;
  PERFORM survey_collaborator_remove_unrouted(member_ids);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- Refuses a collaborator without a route, checked under the lock: the app checks first and answers with a
-- proper error, but a route can end between its check and its insert.
CREATE OR REPLACE FUNCTION survey_collaborator_require_route() RETURNS trigger AS $$
DECLARE
  member_ids text[];
BEGIN
  SELECT array_agg(DISTINCT n."userId") INTO member_ids FROM new_rows n;
  PERFORM survey_collaborator_lock_members(member_ids);
  IF EXISTS (
    SELECT 1 FROM new_rows n WHERE NOT survey_collaborator_has_route(n."userId", n."workspaceId")
  ) THEN
    RAISE EXCEPTION 'A survey collaborator needs access to the workspace'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'SurveyUserCollaborator_route';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "survey_collaborator_route_team_user" ON "TeamUser";
CREATE TRIGGER "survey_collaborator_route_team_user"
AFTER DELETE ON "TeamUser" REFERENCING OLD TABLE AS old_rows
FOR EACH STATEMENT EXECUTE FUNCTION survey_collaborator_route_lost();

DROP TRIGGER IF EXISTS "survey_collaborator_route_workspace_team" ON "WorkspaceTeam";
CREATE TRIGGER "survey_collaborator_route_workspace_team"
AFTER DELETE ON "WorkspaceTeam" REFERENCING OLD TABLE AS old_rows
FOR EACH STATEMENT EXECUTE FUNCTION survey_collaborator_route_lost();

DROP TRIGGER IF EXISTS "survey_collaborator_route_membership" ON "Membership";
CREATE TRIGGER "survey_collaborator_route_membership"
AFTER DELETE ON "Membership" REFERENCING OLD TABLE AS old_rows
FOR EACH STATEMENT EXECUTE FUNCTION survey_collaborator_route_lost();

DROP TRIGGER IF EXISTS "survey_collaborator_route_role" ON "Membership";
CREATE TRIGGER "survey_collaborator_route_role"
AFTER UPDATE ON "Membership" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION survey_collaborator_role_changed();

DROP TRIGGER IF EXISTS "survey_collaborator_route_required" ON "SurveyUserCollaborator";
CREATE TRIGGER "survey_collaborator_route_required"
AFTER INSERT ON "SurveyUserCollaborator" REFERENCING NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION survey_collaborator_require_route();

-- A collaborator removed with their access to the workspace leaves the survey's version behind (ADR-0118).
-- A list read before then answers 409 instead of adding them again, and SpiceDB, which may hold their old
-- relationship for a while, doesn't decide a Restricted survey until it holds the new version: regaining the
-- workspace first gives nothing back. A settled survey that is visible to the workspace stays settled, or
-- everyone there would lose it meanwhile; making it Restricted takes a version of its own.
--
-- An owner's own removal is left out: the member or team still has the workspace, and the save takes a version.
--
-- Members before surveys, each sorted: the order a save takes them in too (`lockCollaboratorRoutes`).
CREATE OR REPLACE FUNCTION survey_collaborator_removed_with_workspace() RETURNS trigger AS $$
DECLARE
  survey_ids text[];
BEGIN
  IF TG_TABLE_NAME = 'SurveyTeamCollaborator' THEN
    SELECT array_agg(DISTINCT o."surveyId") INTO survey_ids
    FROM old_rows o
    WHERE NOT EXISTS (
      SELECT 1 FROM "WorkspaceTeam" wt WHERE wt."workspaceId" = o."workspaceId" AND wt."teamId" = o."teamId"
    );
    IF survey_ids IS NOT NULL THEN
      -- `survey_collaborator_route_lost` locks them next, for the same team.
      PERFORM survey_collaborator_lock_members(ARRAY(
        SELECT DISTINCT tu."userId" FROM old_rows o JOIN "TeamUser" tu ON tu."teamId" = o."teamId"
      ));
    END IF;
  ELSE
    SELECT array_agg(DISTINCT o."surveyId") INTO survey_ids
    FROM old_rows o
    JOIN (
      SELECT held."userId", held."workspaceId"
      FROM (SELECT DISTINCT "userId", "workspaceId" FROM old_rows) held
      WHERE NOT survey_collaborator_has_route(held."userId", held."workspaceId")
    ) lost ON lost."userId" = o."userId" AND lost."workspaceId" = o."workspaceId";
  END IF;
  IF survey_ids IS NULL THEN
    RETURN NULL;
  END IF;

  PERFORM 1 FROM "Survey" WHERE id = ANY(survey_ids) ORDER BY id FOR NO KEY UPDATE;
  UPDATE "Survey"
  SET "visibilityVersion" = "visibilityVersion" + 1,
      "visibilityProjectedVersion" = CASE
        WHEN "visibility" = 'workspace' AND "visibilityProjectedVersion" = "visibilityVersion"
          THEN "visibilityVersion" + 1
        ELSE "visibilityProjectedVersion"
      END
  WHERE id = ANY(survey_ids);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "survey_collaborator_removed_team" ON "SurveyTeamCollaborator";
CREATE TRIGGER "survey_collaborator_removed_team"
AFTER DELETE ON "SurveyTeamCollaborator" REFERENCING OLD TABLE AS old_rows
FOR EACH STATEMENT EXECUTE FUNCTION survey_collaborator_removed_with_workspace();

DROP TRIGGER IF EXISTS "survey_collaborator_removed_user" ON "SurveyUserCollaborator";
CREATE TRIGGER "survey_collaborator_removed_user"
AFTER DELETE ON "SurveyUserCollaborator" REFERENCING OLD TABLE AS old_rows
FOR EACH STATEMENT EXECUTE FUNCTION survey_collaborator_removed_with_workspace();

-- The outbox. Both functions are re-declared whole from their latest versions
-- (20261123120001_dashboard_access_control_projection and 20261201140000_brand_kit_projection). The only
-- changes are the collaborator cases, marked ADR-0117 and ADR-0118.
CREATE OR REPLACE FUNCTION public.authzed_projection_is_grant(target_type text, previous_source jsonb, source jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $$
  SELECT CASE target_type
    -- reconcileUser deletes every relationship while `isActive` is false, so false -> true can only
    -- add them back. `isActive` is the only column the User trigger watches.
    WHEN 'user' THEN
      (previous_source ->> 'isActive') IS DISTINCT FROM 'true'
      AND (source ->> 'isActive') = 'true'

    -- feedback-directory.ts writes assignment edges as `delete` while the directory is archived and
    -- `touch` once it is not. Its parent edge is only ever touched, never re-pointed, so an
    -- organizationId move leaves the old organization's administrators in place: still a revocation.
    WHEN 'feedback_directory' THEN
      (previous_source ->> 'isArchived') = 'true'
      AND (source ->> 'isArchived') IS DISTINCT FROM 'true'
      AND previous_source ->> 'organizationId' IS NOT DISTINCT FROM source ->> 'organizationId'

    -- organization-membership.ts projects every membership row regardless of `accepted` (see the
    -- comment on its readSnapshot), so accepting an invite writes byte-identical relationships.
    -- A `role` move always deletes the relation for the old role, so it stays a revocation.
    WHEN 'membership' THEN
      previous_source ->> 'role' IS NOT DISTINCT FROM source ->> 'role'

    -- survey.ts reconciles the survey's edges to exactly what its row implies. Only restricted -> workspace
    -- on the same owner and workspace provably adds edges without removing any; a write that leaves all
    -- three facts as they were projects byte-identical relationships. Every other move takes access
    -- away from someone: an owner change drops the old owner, a workspace move drops the old workspace,
    -- and workspace -> restricted drops the shared edge.
    --
    -- Except an owner cleared to NULL. Nothing in the app writes that: it is `ON DELETE SET NULL` when the
    -- owning user is deleted, once per survey they owned. Both owner arms of the schema intersect
    -- `workspace->read` (`private_owner & workspace->…`, `owner & workspace->read`), and that user's own
    -- revocation removes their workspace read, so the dropped owner edge takes nothing the user deletion
    -- has not already taken. Counting it would queue one revocation per owned survey and let deleting a
    -- prolific owner arm the freshness guard for every tenant.
    WHEN 'survey' THEN
      (previous_source ->> 'workspaceId') IS NOT DISTINCT FROM (source ->> 'workspaceId')
      AND (
        (previous_source ->> 'ownerId') IS NOT DISTINCT FROM (source ->> 'ownerId')
        OR (source ->> 'ownerId') IS NULL
      )
      AND (
        (previous_source ->> 'visibility') IS NOT DISTINCT FROM (source ->> 'visibility')
        OR (
          (previous_source ->> 'visibility') = 'restricted'
          AND (source ->> 'visibility') = 'workspace'
        )
      )
      -- A collaborator row (ADR-0117) also targets its survey, and is the only source with a
      -- `permission`. Lowering Write to Read takes editing away; every other change only adds.
      AND (
        (previous_source ->> 'permission') IS DISTINCT FROM 'write'
        OR (source ->> 'permission') IS NOT DISTINCT FROM 'write'
      )

    -- `dashboard` and `dashboard_page` updates (a parent move, or a limit row re-keyed) fall through to
    -- ELSE false on purpose: each takes the old parent's or team's access away.
    ELSE false
  END;
$$;

CREATE OR REPLACE FUNCTION public.enqueue_authzed_projection()
 RETURNS trigger
 LANGUAGE plpgsql
AS $$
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
      -- ADR-0118: a collaborator row deleted with its survey, or because the team or member lost the
      -- workspace, takes nothing further away: the survey is gone, or the access that caps the
      -- collaborator is revoked by its own event. Only a removal from a survey that stays narrows.
      WHEN TG_TABLE_NAME = 'SurveyTeamCollaborator' THEN
        EXISTS (SELECT 1 FROM "Survey" WHERE id = source ->> 'surveyId')
        AND EXISTS (
          SELECT 1 FROM "WorkspaceTeam"
          WHERE "workspaceId" = source ->> 'workspaceId' AND "teamId" = source ->> 'teamId'
        )
      WHEN TG_TABLE_NAME = 'SurveyUserCollaborator' THEN
        EXISTS (SELECT 1 FROM "Survey" WHERE id = source ->> 'surveyId')
        AND survey_collaborator_has_route(source ->> 'userId', source ->> 'workspaceId')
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
$$;

-- A collaborator row projects onto its survey, which `apps/web/lib/authzed/survey.ts` reconciles whole.
DROP TRIGGER IF EXISTS "authzed_projection_survey_team_collaborator" ON "SurveyTeamCollaborator";
CREATE TRIGGER "authzed_projection_survey_team_collaborator"
AFTER INSERT OR DELETE OR UPDATE OF "surveyId", "teamId", "workspaceId", "permission" ON "SurveyTeamCollaborator"
FOR EACH ROW EXECUTE FUNCTION enqueue_authzed_projection('survey', 'surveyId', '');

DROP TRIGGER IF EXISTS "authzed_projection_survey_user_collaborator" ON "SurveyUserCollaborator";
CREATE TRIGGER "authzed_projection_survey_user_collaborator"
AFTER INSERT OR DELETE OR UPDATE OF "surveyId", "userId", "workspaceId", "permission" ON "SurveyUserCollaborator"
FOR EACH ROW EXECUTE FUNCTION enqueue_authzed_projection('survey', 'surveyId', '');

-- Queue the `workspace_team` object of every existing grant. Not revocations: until one is delivered, the
-- team's collaborator level is missing and it reads no Restricted survey, which fails closed.
INSERT INTO "AuthzedProjectionOutbox" ("id", "targetType", "primaryId", "secondaryId", "isRevocation", "updatedAt")
SELECT gen_random_uuid()::text, 'workspace_team', "workspaceId", "teamId", false, NOW() FROM "WorkspaceTeam";

COMMIT;
