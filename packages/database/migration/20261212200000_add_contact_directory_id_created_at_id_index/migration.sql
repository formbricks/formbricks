-- ENG-7952: index "Contact"("directoryId", "created_at", "id"), the contacts list's keyset order. The list
-- (`GET /api/v3/contact-directories/{id}/contacts`, which the contacts page pages through) reads one
-- directory's contacts by ("created_at", "id") in either direction, from a cursor. With "directoryId" alone
-- every page read and sorted every contact of the directory; this index hands the page over in order and
-- starts a later page at the cursor. "Contact_directoryId_idx" stays: ONLINE_INDEXES builds it for the
-- contact-directory backfill's upgrade path.
--
-- Built concurrently, so contact writes (identify, CSV imports) never wait for it. Prisma sends each statement
-- of this file on its own, outside a transaction, which CONCURRENTLY needs (packages/database/README.md, "How
-- Prisma applies a migration file"). `lock_timeout = 0` lets the build wait for older transactions instead of
-- failing and leaving an INVALID index that `IF NOT EXISTS` would skip on a retry; `ONLINE_INDEXES` rebuilds
-- one that is.
SET lock_timeout = 0;

CREATE INDEX CONCURRENTLY IF NOT EXISTS "Contact_directoryId_created_at_id_idx" ON "Contact"("directoryId", "created_at", "id");

RESET lock_timeout;
