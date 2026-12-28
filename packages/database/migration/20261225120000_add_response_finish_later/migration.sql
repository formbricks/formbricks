-- ENG-8572: what continuing a response needs (ADR 0120, 0124): the hash of the key the browser holds, and when
-- the respondent last answered. Metadata only: two nullable columns with no default and no index (a response
-- is found by its ID, never by the hash). Responses from before this, and those the previous release saves
-- during an upgrade, keep both empty and can't be continued. Guarded, so the file reruns on a database built
-- with `db:push`.
BEGIN;
SET LOCAL lock_timeout = '1s';

ALTER TABLE "Response" ADD COLUMN IF NOT EXISTS "continueKeyHash" TEXT;
ALTER TABLE "Response" ADD COLUMN IF NOT EXISTS "lastAnsweredAt" TIMESTAMP(3);

COMMIT;
