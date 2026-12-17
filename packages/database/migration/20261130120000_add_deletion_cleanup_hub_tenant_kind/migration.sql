-- AlterEnum
-- A cleanup row that purges one deleted organisation's Hub tenant (ENG-7614). Alone in its file on purpose: a
-- new enum value can't be used in the transaction that adds it, and the CHECKs that name it follow in the next
-- migration. `IF NOT EXISTS` makes a rerun converge. `RESET` hands the connection back as it was, since
-- `prisma migrate deploy` applies consecutive files on one connection.
SET lock_timeout = '1s';
ALTER TYPE "DeletionCleanupKind" ADD VALUE IF NOT EXISTS 'hubTenant' AFTER 'hubResponseOutcome';
RESET lock_timeout;
