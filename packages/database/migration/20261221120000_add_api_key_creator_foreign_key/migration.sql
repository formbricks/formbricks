-- ENG-7393: "ApiKey"."createdBy" becomes a real reference to the key's creator, so the API keys list can
-- show who made a key and whether they are still a member. ON DELETE SET NULL keeps the key: an
-- organization API key belongs to the organization and outlives its creator by design.
--
-- Additive and compatible with the previous release: its pods only ever write the session user's id,
-- which the constraint accepts. Every statement is guarded, so the file reruns on a database built with
-- `db:push`. The constraint is added NOT VALID in a short transaction; rows written before it may still
-- name a deleted user, so the next migration clears those and validates outside this lock.
BEGIN;
SET LOCAL lock_timeout = '1s';

-- Deleting a user sets its keys' "createdBy" to NULL; without this index each deletion scans "ApiKey".
-- The table is small and the lock lasts only for the build.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "ApiKey_createdBy_idx" ON "ApiKey"("createdBy");

DO $$
BEGIN
  ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

COMMIT;
