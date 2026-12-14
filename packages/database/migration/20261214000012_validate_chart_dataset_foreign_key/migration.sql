-- Scan outside the preceding ACCESS EXCLUSIVE transaction. Existing and new references remain
-- enforced, and validation permits normal reads and writes. Safe when db:push already validated it.
BEGIN;
SET LOCAL lock_timeout = '1s';
ALTER TABLE "Chart" VALIDATE CONSTRAINT "Chart_feedbackDirectoryId_fkey";
COMMIT;
