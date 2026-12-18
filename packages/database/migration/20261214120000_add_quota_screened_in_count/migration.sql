-- A running count of each quota's screened-in links whose response counts, so judging a quota full needn't
-- count its links inside every response write (ENG-3784). 20261214120001 fills it in; nothing in the app reads
-- or writes it yet, so the previous release's pods keep working during a rolling upgrade.
SET lock_timeout = '1s';

-- A constant default: Postgres stores it in the catalog, so the table is not rewritten.
ALTER TABLE "SurveyQuota" ADD COLUMN IF NOT EXISTS "screenedInCount" INTEGER NOT NULL DEFAULT 0;

RESET lock_timeout;
