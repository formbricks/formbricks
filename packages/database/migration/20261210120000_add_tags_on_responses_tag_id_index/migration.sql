-- An index leading with "tagId" on "TagsOnResponses" (ENG-2897). The primary key is ("responseId", "tagId"),
-- so "which responses carry tag X" had to read the whole junction table. Additive only; guarded so the file reruns
-- on a database built with `db:push`.
--
-- Built concurrently, so tag writes never wait for it. Prisma sends each statement of this file on its own,
-- outside a transaction, which CONCURRENTLY needs (packages/database/README.md, "How Prisma applies a
-- migration file"). `lock_timeout = 0` lets the build wait for older transactions instead of failing and
-- leaving an INVALID index that `IF NOT EXISTS` would skip on a retry.
SET lock_timeout = 0;

CREATE INDEX CONCURRENTLY IF NOT EXISTS "TagsOnResponses_tagId_responseId_idx" ON "TagsOnResponses"("tagId", "responseId");

RESET lock_timeout;
