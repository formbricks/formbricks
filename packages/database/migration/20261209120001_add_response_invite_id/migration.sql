-- Workflows Part 3, survey invites (ENG-7789, ADR 0094). Database change 2 of the spec, first half: the
-- optional "Response"."inviteId" column and its link to the invite. Metadata only: a nullable column with no
-- default, and a foreign key added NOT VALID, so nothing scans the responses table while this file holds its
-- lock. No existing row has a value, so there is nothing a validation would find. The previous release never
-- writes the column, so its writes stay valid. Its unique index is built concurrently in the next file.
--
-- Guarded, so the file reruns on a database built with `db:push`.
BEGIN;
SET LOCAL lock_timeout = '1s';

ALTER TABLE "Response" ADD COLUMN IF NOT EXISTS "inviteId" TEXT;

DO $$
BEGIN
  ALTER TABLE "Response" ADD CONSTRAINT "Response_inviteId_fkey" FOREIGN KEY ("inviteId") REFERENCES "SurveyInvite"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

COMMIT;
