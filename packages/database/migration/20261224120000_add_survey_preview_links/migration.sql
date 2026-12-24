-- Survey preview links (ENG-8495, ADR 0116): one row per survey, made the first time its link is turned on.
-- Additive only: the previous release never reads the table. Every statement is guarded, so the file reruns
-- on a database built with `db:push`.
--
-- One transaction, so a failed run leaves nothing behind. The table is new and empty, so its index is built
-- plainly and its foreign key is validated at once: there is nothing to scan.
BEGIN;
SET LOCAL lock_timeout = '1s';

CREATE TABLE IF NOT EXISTS "SurveyPreviewLink" (
    "surveyId" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenEncrypted" TEXT NOT NULL,

    CONSTRAINT "SurveyPreviewLink_pkey" PRIMARY KEY ("surveyId")
);

-- The table is new and empty, so a plain index build blocks nothing.
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX IF NOT EXISTS "SurveyPreviewLink_tokenHash_key" ON "SurveyPreviewLink"("tokenHash");

DO $$
BEGIN
  ALTER TABLE "SurveyPreviewLink" ADD CONSTRAINT "SurveyPreviewLink_surveyId_fkey" FOREIGN KEY ("surveyId") REFERENCES "Survey"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

COMMIT;
