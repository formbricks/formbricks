-- ENG-8573: "Allow respondents to finish later" of a Website & App survey. Nullable with no default: empty
-- means off, for new and existing surveys. Metadata only, and guarded, so the file reruns on a database
-- built with `db:push`.
BEGIN;
SET LOCAL lock_timeout = '1s';

ALTER TABLE "Survey" ADD COLUMN IF NOT EXISTS "finishLater" JSONB;

COMMIT;
