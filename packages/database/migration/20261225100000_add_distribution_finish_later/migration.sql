-- ENG-8571: "Allow respondents to finish later" and how long a response stays in progress. Empty means off,
-- so existing distributions keep it off. The default comes in a second statement, after the column: it only
-- reaches new rows, the Survey link that `distribution_survey_link` inserts and the previous release's
-- inserts included. Metadata only, and guarded, so the file reruns on a database built with `db:push`.
BEGIN;
SET LOCAL lock_timeout = '1s';

ALTER TABLE "Distribution" ADD COLUMN IF NOT EXISTS "finishLater" JSONB;
ALTER TABLE "Distribution" ALTER COLUMN "finishLater" SET DEFAULT '{"enabled": true, "duration": "1w"}';

COMMIT;
