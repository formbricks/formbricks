-- Brand kits: the public files a deleted workspace left in storage because a kit still showed them
-- (an upgraded kit's logo filed under its workspace). The storage route looks a file up here by its key
-- instead of scanning every kit's image fields per request. Sorts after the brand kit upgrade
-- (20261201130000_add_brand_kits through 20261201150000_brand_kit_trigger_guards); only adds a table that
-- the previous release never reads.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS "BrandKitRetainedFile" (
    "storageKey" TEXT NOT NULL,
    "brandKitId" TEXT NOT NULL,

    CONSTRAINT "BrandKitRetainedFile_pkey" PRIMARY KEY ("storageKey","brandKitId")
);

-- The table is new and empty, so a plain index build blocks nothing.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "BrandKitRetainedFile_brandKitId_idx" ON "BrandKitRetainedFile"("brandKitId");

-- The table is new and empty: there is nothing to validate.
DO $$
BEGIN
  ALTER TABLE "BrandKitRetainedFile" ADD CONSTRAINT "BrandKitRetainedFile_brandKitId_fkey" FOREIGN KEY ("brandKitId") REFERENCES "BrandKit"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

COMMIT;
