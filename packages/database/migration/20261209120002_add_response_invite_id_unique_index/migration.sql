-- Workflows Part 3, survey invites (ENG-7789, ADR 0071). Database change 2 of the spec, second half: the
-- unique index on "Response"."inviteId", which is what makes an invite answerable once. The column comes from
-- the previous migration, 20261209120001_add_response_invite_id, and holds no value yet.
--
-- Built concurrently, so response writes never wait for it. Prisma sends each statement of this file on its
-- own, outside a transaction, which CONCURRENTLY needs (packages/database/README.md, "How Prisma applies a
-- migration file"). `lock_timeout = 0` lets the build wait for older transactions instead of failing and
-- leaving an INVALID index that `IF NOT EXISTS` would skip on a retry.
SET lock_timeout = 0;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "Response_inviteId_key" ON "Response"("inviteId");

RESET lock_timeout;
