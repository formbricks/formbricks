-- ENG-7393: clear "createdBy" on keys whose creator account no longer exists, then validate the
-- constraint the previous migration added. Runs after that migration committed, so no new dangling
-- reference can appear: inserts are checked and user deletions set the column to NULL. Outside its
-- ACCESS EXCLUSIVE lock, so normal reads and writes continue. Safe when `db:push` already validated it.
UPDATE "ApiKey" AS "key"
SET "createdBy" = NULL
WHERE "key"."createdBy" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "User" AS "user" WHERE "user"."id" = "key"."createdBy");

BEGIN;
SET LOCAL lock_timeout = '1s';
ALTER TABLE "ApiKey" VALIDATE CONSTRAINT "ApiKey_createdBy_fkey";
COMMIT;
