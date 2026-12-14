-- Metadata only. Source edits commit even when Hub is unavailable.
BEGIN;
SET LOCAL lock_timeout = '1s';
CREATE TABLE IF NOT EXISTS "TaxonomyContextDelivery" (
  "feedbackDirectoryId" TEXT PRIMARY KEY,
  "desiredVersion" INTEGER NOT NULL DEFAULT 1 CHECK ("desiredVersion" > 0),
  "desiredGraphId" TEXT NOT NULL,
  "desiredGraphRevision" INTEGER NOT NULL CHECK ("desiredGraphRevision" > 0),
  "appliedVersion" INTEGER NOT NULL DEFAULT 0 CHECK ("appliedVersion" >= 0 AND "appliedVersion" <= "desiredVersion"),
  "appliedGraphId" TEXT,
  "appliedGraphRevision" INTEGER,
  "appliedContentHash" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0 CHECK ("attempts" BETWEEN 0 AND 30),
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leaseToken" TEXT,
  "leaseExpiresAt" TIMESTAMP(3),
  "correlationId" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  "lastFailureCategory" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Source-table triggers also write on db:push installations; they need the server-side default.
ALTER TABLE "TaxonomyContextDelivery" ALTER COLUMN "correlationId" SET DEFAULT gen_random_uuid()::text;
DO $$ BEGIN
  ALTER TABLE "TaxonomyContextDelivery" ADD CONSTRAINT "TaxonomyContextDelivery_feedbackDirectoryId_fkey"
    FOREIGN KEY ("feedbackDirectoryId") REFERENCES "FeedbackDirectory" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- CREATE TABLE may have been skipped on a db:push installation, which does not model CHECKs.
DO $$ BEGIN
  ALTER TABLE "TaxonomyContextDelivery" ADD CONSTRAINT "TaxonomyContextDelivery_desiredVersion_check"
    CHECK ("desiredVersion" > 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "TaxonomyContextDelivery" ADD CONSTRAINT "TaxonomyContextDelivery_desiredGraphRevision_check"
    CHECK ("desiredGraphRevision" > 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "TaxonomyContextDelivery" ADD CONSTRAINT "TaxonomyContextDelivery_appliedVersion_check"
    CHECK ("appliedVersion" >= 0 AND "appliedVersion" <= "desiredVersion");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "TaxonomyContextDelivery" ADD CONSTRAINT "TaxonomyContextDelivery_attempts_check"
    CHECK ("attempts" BETWEEN 0 AND 30);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- New empty table, before producers or the separate backfill populate it.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "TaxonomyContextDelivery_pending_idx"
  ON "TaxonomyContextDelivery" ("nextAttemptAt", "feedbackDirectoryId")
  WHERE "appliedVersion" < "desiredVersion";
CREATE TABLE IF NOT EXISTS "TaxonomyContextDeliveryCursor" (
  "id" INTEGER PRIMARY KEY DEFAULT 1,
  "lastDatasetId" TEXT
);
DO $$ BEGIN
  ALTER TABLE "TaxonomyContextDeliveryCursor" ADD CONSTRAINT "TaxonomyContextDeliveryCursor_singleton"
    CHECK ("id"=1);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
COMMIT;
