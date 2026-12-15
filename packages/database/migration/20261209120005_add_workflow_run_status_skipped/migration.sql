-- AlterEnum
-- Workflows Part 3, the Schedule trigger (ENG-7795, ADR 0084). Database change 5 of the spec: a firing that
-- starts no run is a run with the status `skipped`. Alone in its file on purpose: a new enum value can't be
-- used in the transaction that adds it. `IF NOT EXISTS` makes a rerun converge. `RESET` hands the connection
-- back as it was, since `prisma migrate deploy` applies consecutive files on one connection.
--
-- Rolling upgrade: a server of the previous release can't read a run with this status, but none exists
-- during an upgrade. A skipped row needs a Schedule workflow enabled on a new server and a firing at least
-- 10 minutes later, and the tick only starts once the upgrade has finished.
SET lock_timeout = '1s';
ALTER TYPE "WorkflowRunStatus" ADD VALUE IF NOT EXISTS 'skipped' AFTER 'canceled';
RESET lock_timeout;
