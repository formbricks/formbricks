-- A dataset still cannot be deleted while a chart refers to it at transaction commit. Defer this
-- NO ACTION check until both organization cascades have removed their children.
-- Keep the DDL transaction short; validation runs in the following migration.
BEGIN;
SET LOCAL lock_timeout = '1s';
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid='"Chart"'::regclass
      AND conname='Chart_feedbackDirectoryId_fkey' AND confrelid='"FeedbackDirectory"'::regclass
      AND confdeltype='a' AND confupdtype='c' AND condeferrable AND condeferred
  ) THEN
    ALTER TABLE "Chart" DROP CONSTRAINT IF EXISTS "Chart_feedbackDirectoryId_fkey";
    ALTER TABLE "Chart" ADD CONSTRAINT "Chart_feedbackDirectoryId_fkey"
      FOREIGN KEY("feedbackDirectoryId") REFERENCES "FeedbackDirectory"("id")
      ON DELETE NO ACTION ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED NOT VALID;
  END IF;
END $$;
COMMIT;
