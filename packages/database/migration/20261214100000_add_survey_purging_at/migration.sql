-- When the archive purge started deleting a survey's data. The purge deletes in batches, so a survey with
-- it set has already lost some of its data, and restoring it is refused. Nothing sets it in this release,
-- and the previous release never reads it.

BEGIN;
SET LOCAL lock_timeout = '1s';

-- No default and no index: a nullable column without a default changes only the catalog, never the rows.
ALTER TABLE "Survey" ADD COLUMN IF NOT EXISTS "purgingAt" TIMESTAMP(3);

COMMIT;
