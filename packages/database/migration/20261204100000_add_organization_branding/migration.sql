-- Formbricks branding moves from the workspace to the organization: whether link and in-app surveys show
-- the "Powered by Formbricks" badge is now one setting per organization (Organization settings > General).
-- 20261204100001 copies the workspaces' values over. The workspace columns stay for one release, because
-- the previous release still reads them during a rolling upgrade.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- A constant default: Postgres stores it in the catalog, so neither column rewrites the table.
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "linkSurveyBranding" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "inAppSurveyBranding" BOOLEAN NOT NULL DEFAULT true;

COMMIT;
