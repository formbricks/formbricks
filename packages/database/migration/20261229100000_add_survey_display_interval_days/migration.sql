-- ENG-8621 (ADR 0128): the days after which a "displayOnce" survey may show the same visitor again. Empty
-- means it shows only once, as before. Metadata only: a nullable column with no default. The previous
-- release never reads or writes it, so its pods keep working and show the survey once. Guarded, so the
-- file reruns on a database built with `db:push`.
BEGIN;
SET LOCAL lock_timeout = '1s';

ALTER TABLE "Survey" ADD COLUMN IF NOT EXISTS "displayIntervalDays" INTEGER;

COMMIT;
