-- Pop-up creatives: a third creative type, a dialog over a backdrop. Additive only: two enum values, three
-- nullable columns, a unique index, three plain indexes, two foreign keys and a CHECK. No existing column
-- changes and no data moves; no Pop-up exists yet, so nothing is backfilled.
--
-- - "CreativeType" gains 'popup'; "CreativeShowOn" gains 'creative' ("Only when a creative opens it",
--   Pop-ups only). No such row exists until a new pod writes one.
--
-- During a rolling upgrade, once a new pod has written such rows, pods of the previous release still serving
-- fail for that workspace until the rollout ends. Finish the rollout before publishing Pop-ups:
-- - Every query of theirs that reads creatives with their type or `showOn` throws, because Prisma rejects
--   the enum value it does not know ('popup', 'creative') and fails the whole query, not only the row.
--   That includes the environment and targeting reads behind the website script, so website surveys,
--   Feedback buttons and Banners stop for that workspace's visitors served by those pods (a cached response
--   written by a new pod hides it only partly), as well as the creatives list and reads.
-- - They answer 500 to a PATCH that gives a feedback button or banner opening a Pop-up a survey or a link
--   Destination: they do not clear "popupId", so the CHECK below refuses the row. Nothing is written.
-- - They draw a banner or feedback button that opens a Pop-up as one without a Destination, and answer 500
--   instead of 409 to deleting a brand kit a Pop-up uses (they don't count Pop-ups; the key below refuses).
-- - "brandKitId": the brand kit a Pop-up wears (ADR 0108). NO ACTION, so deleting a kit a Pop-up uses
--   fails, while an organization delete still removes the creative through the workspace cascade first.
-- - "popupId": the Pop-up a feedback button or a banner opens. A composite key ("popupId",
--   "workspaceId") onto "Creative"("id", "workspaceId"), NO ACTION, built like the survey Destination
--   (ADR 0012), so a creative can only open a Pop-up of its own workspace. It needs the unique
--   ("id", "workspaceId") index.
-- - "delaySeconds": a Pop-up's delay before it shows; NULL or 0 is none.
--
-- "Creative" (6.2.0) is small, so the indexes are built in one short transaction: CONCURRENTLY can't run
-- inside one. Every statement is guarded, so a re-run, or a database built with
-- `db:push`, converges. `ALTER TYPE ... ADD VALUE` may run in a transaction as long as nothing in it uses
-- the new value.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- AlterEnum
ALTER TYPE "CreativeType" ADD VALUE IF NOT EXISTS 'popup';

-- AlterEnum
ALTER TYPE "CreativeShowOn" ADD VALUE IF NOT EXISTS 'creative';

-- AlterTable
ALTER TABLE "Creative" ADD COLUMN IF NOT EXISTS "brandKitId" TEXT;
ALTER TABLE "Creative" ADD COLUMN IF NOT EXISTS "popupId" TEXT;
ALTER TABLE "Creative" ADD COLUMN IF NOT EXISTS "delaySeconds" INTEGER;

-- CreateIndex
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX IF NOT EXISTS "Creative_id_workspaceId_key" ON "Creative"("id", "workspaceId");

-- CreateIndex
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "Creative_brandKitId_idx" ON "Creative"("brandKitId");

-- CreateIndex
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "Creative_popupId_idx" ON "Creative"("popupId");

-- AddForeignKey
DO $$
BEGIN
  ALTER TABLE "Creative" ADD CONSTRAINT "Creative_brandKitId_fkey" FOREIGN KEY ("brandKitId") REFERENCES "BrandKit"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$
BEGIN
  ALTER TABLE "Creative" ADD CONSTRAINT "Creative_popupId_workspaceId_fkey" FOREIGN KEY ("popupId", "workspaceId") REFERENCES "Creative"("id", "workspaceId") ON DELETE NO ACTION ON UPDATE NO ACTION;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- A creative opens at most one Destination: a Pop-up excludes a survey and a link. The API validates
-- this; the CHECK is a backstop, which Prisma neither models nor drops.
DO $$
BEGIN
  ALTER TABLE "Creative" ADD CONSTRAINT "Creative_popup_destination_check" CHECK ("popupId" IS NULL OR num_nonnulls("surveyId", "linkUrl") = 0);
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

COMMIT;
