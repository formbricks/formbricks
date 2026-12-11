-- ENG-3786: index "Display"("surveyId", "created_at"), replacing "Display_surveyId_idx". The summary's
-- date-filtered display count and the impressions list (newest first) then read only the survey's displays
-- in the range, in order, instead of every display of the survey. Lookups by "surveyId" alone use its
-- leading column, so the next migration drops the old index once this one is built.
--
-- Built concurrently, so display writes (one per survey shown) never wait for it. Prisma sends each statement
-- of this file on its own, outside a transaction, which CONCURRENTLY needs (packages/database/README.md, "How
-- Prisma applies a migration file"). `lock_timeout = 0` lets the build wait for older transactions instead of
-- failing and leaving an INVALID index that `IF NOT EXISTS` would skip on a retry; `ONLINE_INDEXES` rebuilds
-- one that is.
SET lock_timeout = 0;

CREATE INDEX CONCURRENTLY IF NOT EXISTS "Display_surveyId_created_at_idx" ON "Display"("surveyId", "created_at");

RESET lock_timeout;
