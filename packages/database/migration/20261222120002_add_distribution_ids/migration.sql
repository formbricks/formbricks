-- ENG-8344 (ADR 0113): the distribution each response, display and survey invite came through. Metadata
-- only: nullable columns with no default, and foreign keys added NOT VALID, so nothing scans these large
-- tables while this file holds their locks. A NOT VALID key is still checked on every insert and update,
-- including the backfill's, so every value written is valid. The previous release never writes the columns,
-- so its writes stay valid.
--
-- `20261222120003_backfill_distribution_ids` then points the existing rows of each link survey at its Survey
-- link. The indexes are in ONLINE_INDEXES (src/scripts/online-indexes.ts), built concurrently after the last
-- migration, so the backfill writes without index upkeep.
--
-- Response: NO ACTION, so a distribution with responses can't be deleted, while a survey or workspace delete,
-- which cascades to both, still succeeds (checked at the end of the statement, unlike RESTRICT).
-- Display: SET NULL. SurveyInvite: CASCADE (ADR 0116). SurveyInvite's column stays nullable this release.
--
-- Guarded, so the file reruns on a database built with `db:push`.
BEGIN;
SET LOCAL lock_timeout = '1s';

ALTER TABLE "Response" ADD COLUMN IF NOT EXISTS "distributionId" TEXT;
ALTER TABLE "Display" ADD COLUMN IF NOT EXISTS "distributionId" TEXT;
ALTER TABLE "SurveyInvite" ADD COLUMN IF NOT EXISTS "distributionId" TEXT;

DO $$
BEGIN
  ALTER TABLE "Response" ADD CONSTRAINT "Response_distributionId_fkey" FOREIGN KEY ("distributionId") REFERENCES "Distribution"("id") ON DELETE NO ACTION ON UPDATE CASCADE NOT VALID;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "Display" ADD CONSTRAINT "Display_distributionId_fkey" FOREIGN KEY ("distributionId") REFERENCES "Distribution"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "SurveyInvite" ADD CONSTRAINT "SurveyInvite_distributionId_fkey" FOREIGN KEY ("distributionId") REFERENCES "Distribution"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

COMMIT;
