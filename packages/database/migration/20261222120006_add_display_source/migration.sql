-- ENG-8353: the network a Social post's open came from, the `source` link parameter, so its opens can be
-- split by network like its responses (`meta.source`). Metadata only: a nullable column with no default.
-- Opens from before this count as untagged. The previous release never writes it. Guarded, so the file
-- reruns on a database built with `db:push`.
BEGIN;
SET LOCAL lock_timeout = '1s';

ALTER TABLE "Display" ADD COLUMN IF NOT EXISTS "source" TEXT;

COMMIT;
