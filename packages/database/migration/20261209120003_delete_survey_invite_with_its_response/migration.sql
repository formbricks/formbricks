-- Workflows Part 3, survey invites (ENG-7791, ADR 0078). Database change 3 of the spec: a response that is
-- deleted takes its survey invite with it, as a whole row.
--
-- An invite holds a person's Embedded Data, contact and external reference, and invites have no screen in
-- the app. Responses are deleted in six places in the code (by hand, by v1, v2 and v3 calls, by a Data
-- Retention policy, by a survey reset), in five implementations with no shared step, and an invite has
-- nothing outside the database. So the database does the whole job: after a statement deletes responses,
-- this trigger deletes the invites those responses came from. It holds for every delete, the Data
-- Retention policy's included (unlike the retention-notice trigger beside it), and for unfinished
-- responses as for finished ones.
--
-- The other direction needs no trigger: "Response"."inviteId" references the invite ON DELETE CASCADE, so
-- an invite that is deleted (its own delete call, its contact's or its survey's cascade) takes its
-- response. When a response goes through that cascade, this trigger runs for it too and finds its invite
-- already gone in the same statement, so the second delete removes nothing.
--
-- Statement-level, over the deleted rows, so a bulk delete costs one DELETE, not one per response. The
-- invites are found by their primary key. Built like `retention_notice_void_on_response_delete`
-- (20261012120000). Guarded, so the file can run again safely: the function is replaced and the trigger
-- dropped before it is created.
BEGIN;
-- CREATE TRIGGER takes a SHARE ROW EXCLUSIVE lock on "Response", which waits for the writes in flight
-- and holds new ones while it waits: give up after a second instead. The transaction then rolls the
-- whole file back and the deploy stops with the migration recorded as failed; once the database is
-- quieter, mark it rolled back (`prisma migrate resolve --rolled-back`) and deploy again. See "How Prisma
-- applies a migration file" in packages/database/README.md.
SET LOCAL lock_timeout = '1s';

CREATE OR REPLACE FUNCTION survey_invite_delete_on_response_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "SurveyInvite"
  WHERE "id" IN (SELECT "inviteId" FROM old_rows WHERE "inviteId" IS NOT NULL);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS survey_invite_delete_on_response_delete ON "Response";
CREATE TRIGGER survey_invite_delete_on_response_delete
  AFTER DELETE ON "Response"
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION survey_invite_delete_on_response_delete();

COMMIT;
