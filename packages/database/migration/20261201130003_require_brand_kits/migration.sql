-- ENG-7660: every survey and every workspace has its kit now, so validate the foreign keys
-- `20261201130000_add_brand_kits` added NOT VALID and make "Survey"."brandKitId" and
-- "Workspace"."defaultBrandKitId" required. From here on, inserting a survey or a workspace without a kit
-- gets one from the triggers of the schema step, and nothing can clear it.
--
-- SET NOT NULL would scan "Survey" under ACCESS EXCLUSIVE. A CHECK constraint added NOT VALID and then
-- validated scans it under SHARE UPDATE EXCLUSIVE instead, which lets reads and writes through, and
-- PostgreSQL then skips the scan for SET NOT NULL. No transaction around the file, so each statement
-- holds its lock only for itself. Every statement is a no-op on a rerun.
SET lock_timeout = '5s';

-- squawk-ignore prefer-robust-stmts
ALTER TABLE "Organization" VALIDATE CONSTRAINT "Organization_defaultBrandKitId_fkey";
-- squawk-ignore prefer-robust-stmts
ALTER TABLE "Workspace" VALIDATE CONSTRAINT "Workspace_defaultBrandKitId_fkey";
-- squawk-ignore prefer-robust-stmts
ALTER TABLE "Survey" VALIDATE CONSTRAINT "Survey_brandKitId_fkey";

DO $$
BEGIN
  ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_defaultBrandKitId_not_null" CHECK ("defaultBrandKitId" IS NOT NULL) NOT VALID;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
-- squawk-ignore prefer-robust-stmts
ALTER TABLE "Workspace" VALIDATE CONSTRAINT "Workspace_defaultBrandKitId_not_null";
-- The validated CHECK proves it, so this does not scan.
-- squawk-ignore adding-not-nullable-field, prefer-robust-stmts
ALTER TABLE "Workspace" ALTER COLUMN "defaultBrandKitId" SET NOT NULL;
ALTER TABLE "Workspace" DROP CONSTRAINT IF EXISTS "Workspace_defaultBrandKitId_not_null";

DO $$
BEGIN
  ALTER TABLE "Survey" ADD CONSTRAINT "Survey_brandKitId_not_null" CHECK ("brandKitId" IS NOT NULL) NOT VALID;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
-- squawk-ignore prefer-robust-stmts
ALTER TABLE "Survey" VALIDATE CONSTRAINT "Survey_brandKitId_not_null";
-- The validated CHECK proves it, so this does not scan.
-- squawk-ignore adding-not-nullable-field, prefer-robust-stmts
ALTER TABLE "Survey" ALTER COLUMN "brandKitId" SET NOT NULL;
ALTER TABLE "Survey" DROP CONSTRAINT IF EXISTS "Survey_brandKitId_not_null";

RESET lock_timeout;
