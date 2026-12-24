-- ENG-8346 (ADR 0115, 0116): a survey invite stores its status. Metadata only: an enum and a column with a
-- constant default, so nothing scans the table while this file holds its lock.
--
-- The trigger writes the status from the timestamps on every insert and update, in the statement that
-- changes them, so it can never disagree with them, whoever writes: this release, the previous release's
-- pods during the rolling upgrade, or a raw SQL write. Expired is not stored; it is read from `expiresAt`.
-- It also gives an invite inserted without a distribution its survey's Survey link: the previous release's
-- pods never set one.
--
-- `20261222120005_backfill_survey_invites` then writes the status of the invites made before this file.
-- The index is in ONLINE_INDEXES (src/scripts/online-indexes.ts), built concurrently after the backfill.
--
-- Guarded, so the file reruns on a database built with `db:push`.
BEGIN;
SET LOCAL lock_timeout = '1s';

DO $$
BEGIN
  CREATE TYPE "SurveyInviteStatus" AS ENUM ('created', 'opened', 'started', 'completed', 'revoked');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "SurveyInvite" ADD COLUMN IF NOT EXISTS "status" "SurveyInviteStatus" NOT NULL DEFAULT 'created';

-- The order of ADR 0092 without Expired: Completed, then Revoked, Started, Opened and Created.
CREATE OR REPLACE FUNCTION survey_invite_status() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW."status" := CASE
    WHEN NEW."completedAt" IS NOT NULL THEN 'completed'
    WHEN NEW."revokedAt" IS NOT NULL THEN 'revoked'
    WHEN NEW."startedAt" IS NOT NULL THEN 'started'
    WHEN NEW."openedAt" IS NOT NULL THEN 'opened'
    ELSE 'created'
  END::"SurveyInviteStatus";

  IF NEW."distributionId" IS NULL THEN
    SELECT d."id" INTO NEW."distributionId"
    FROM "Distribution" d
    WHERE d."surveyId" = NEW."surveyId" AND d."isSurveyLink";
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS survey_invite_status ON "SurveyInvite";
CREATE TRIGGER survey_invite_status
  BEFORE INSERT OR UPDATE ON "SurveyInvite"
  FOR EACH ROW EXECUTE FUNCTION survey_invite_status();

COMMIT;
