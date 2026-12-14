-- ENG-3786: index "SurveyFollowUp"("surveyId"). Every survey load selects the survey's follow-ups, and with
-- no index that read scans the whole table, every tenant's rows. Survey deletes scan it too, through the
-- foreign key's cascade. Additive only: previous-release pods never rely on it.
--
-- Built concurrently, so follow-up writes never wait for it. Prisma sends each statement of this file on its
-- own, outside a transaction, which CONCURRENTLY needs (packages/database/README.md, "How Prisma applies a
-- migration file"). `lock_timeout = 0` lets the build wait for older transactions instead of failing and
-- leaving an INVALID index that `IF NOT EXISTS` would skip on a retry; `ONLINE_INDEXES` rebuilds one that is.
SET lock_timeout = 0;

CREATE INDEX CONCURRENTLY IF NOT EXISTS "SurveyFollowUp_surveyId_idx" ON "SurveyFollowUp"("surveyId");

RESET lock_timeout;
