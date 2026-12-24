-- ENG-8343 (ADRs 0114, 0116): distributions, schema step. The "Distribution" table, its enums and indexes,
-- and the `distribution_survey_link` trigger that keeps every link survey's Survey link. Additive only: the
-- previous release never reads the table. Every statement is guarded, so the file reruns on a database built
-- with `db:push`. `20261222120001_create_survey_links` then gives every existing link survey its Survey link.
--
-- The trigger, on "Survey", serves every writer the same way (the app, seeds, fixtures, and the previous
-- release's pods during a rolling upgrade, which know nothing of distributions):
--  - a survey inserted as `link`, or switched to `link`, gets its Survey link, unless it has one;
--  - a change to the survey's link settings ("pin", "isVerifyEmailEnabled", "recaptcha", "metadata",
--    "slug", "singleUse") is copied onto its Survey link. `singleUse.enabled` becomes "Only people with an
--    invite".
-- Saving a Survey link writes its settings back to those survey columns, so the copy above is then a no-op.
-- Both directions last one minor release; the next one stops the write-back and drops the trigger.
--
-- Ids made here are 'c' and 24 hex characters, like `brand_kit_workspace_default`'s: the API validates ids
-- as cuid2 (lowercase letters and digits).
--
-- One transaction, so a failed run leaves nothing behind. The table is new and empty, so its indexes are
-- built plainly and its foreign keys are validated at once: there is nothing to scan.
BEGIN;
SET LOCAL lock_timeout = '1s';

DO $$
BEGIN
  CREATE TYPE "DistributionType" AS ENUM ('link', 'qr_code', 'social_post', 'website_embed', 'email_embed');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  CREATE TYPE "DistributionStatus" AS ENUM ('draft', 'active', 'paused', 'archived');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  CREATE TYPE "DistributionAccess" AS ENUM ('anyone', 'invite_only');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "Distribution" (
    "id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "name" TEXT NOT NULL,
    "type" "DistributionType" NOT NULL,
    "status" "DistributionStatus" NOT NULL DEFAULT 'draft',
    "isSurveyLink" BOOLEAN NOT NULL DEFAULT false,
    "surveyId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "access" "DistributionAccess" NOT NULL DEFAULT 'anyone',
    "pin" TEXT,
    "isVerifyEmailEnabled" BOOLEAN NOT NULL DEFAULT false,
    "recaptcha" JSONB DEFAULT '{"enabled": false, "threshold":0.1}',
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "slug" TEXT,
    "config" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "Distribution_pkey" PRIMARY KEY ("id")
);

-- The table is new and empty, so a plain index build blocks nothing.
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX IF NOT EXISTS "Distribution_slug_key" ON "Distribution"("slug");

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "Distribution_surveyId_created_at_idx" ON "Distribution"("surveyId", "created_at");

-- Deleting a workspace or an organization cascades here; without this index Postgres scans every row.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "Distribution_workspaceId_idx" ON "Distribution"("workspaceId");

-- At most one Survey link per survey. Partial, so it can't be declared in the Prisma schema.
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX IF NOT EXISTS "Distribution_surveyId_survey_link_key" ON "Distribution"("surveyId") WHERE "isSurveyLink";

-- The table is new and empty: there is nothing to validate.
DO $$
BEGIN
  ALTER TABLE "Distribution" ADD CONSTRAINT "Distribution_surveyId_workspaceId_fkey" FOREIGN KEY ("surveyId", "workspaceId") REFERENCES "Survey"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "Distribution" ADD CONSTRAINT "Distribution_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE OR REPLACE FUNCTION distribution_survey_link() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  survey_access "DistributionAccess" := CASE
    WHEN NEW."singleUse"->>'enabled' = 'true' THEN 'invite_only'::"DistributionAccess"
    ELSE 'anyone'::"DistributionAccess"
  END;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    UPDATE "Distribution" d
    SET "access" = survey_access,
        "pin" = NEW."pin",
        "isVerifyEmailEnabled" = NEW."isVerifyEmailEnabled",
        "recaptcha" = NEW."recaptcha",
        "metadata" = NEW."metadata",
        "slug" = NEW."slug",
        "updated_at" = now() AT TIME ZONE 'UTC'
    WHERE d."surveyId" = NEW."id"
      AND d."isSurveyLink"
      AND (d."access", d."pin", d."isVerifyEmailEnabled", d."recaptcha", d."metadata", d."slug")
        IS DISTINCT FROM (survey_access, NEW."pin", NEW."isVerifyEmailEnabled", NEW."recaptcha", NEW."metadata", NEW."slug");
  END IF;

  IF NEW."type" = 'link' THEN
    INSERT INTO "Distribution" (
      "id", "created_at", "updated_at", "name", "type", "status", "isSurveyLink", "surveyId", "workspaceId",
      "access", "pin", "isVerifyEmailEnabled", "recaptcha", "metadata", "slug"
    )
    VALUES (
      'c' || left(replace(gen_random_uuid()::TEXT, '-', ''), 24), now() AT TIME ZONE 'UTC',
      now() AT TIME ZONE 'UTC', 'Survey link', 'link', 'active', true, NEW."id", NEW."workspaceId",
      survey_access, NEW."pin", NEW."isVerifyEmailEnabled", NEW."recaptcha", NEW."metadata", NEW."slug"
    )
    ON CONFLICT ("surveyId") WHERE "isSurveyLink" DO NOTHING;
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS distribution_survey_link ON "Survey";
CREATE TRIGGER distribution_survey_link
  AFTER INSERT OR UPDATE OF "type", "pin", "isVerifyEmailEnabled", "recaptcha", "metadata", "slug", "singleUse"
  ON "Survey"
  FOR EACH ROW EXECUTE FUNCTION distribution_survey_link();

COMMIT;
