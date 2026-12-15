-- A brand kit's email style (ADR 0098): logo, six colors and footer text for respondent emails. Only the
-- fields an owner set are stored; null follows the kit's survey style. 20261210100001 seeds the logo from
-- the organization's former email logo. Nothing in the previous release reads the column.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- No default: a nullable column without one changes only the catalog, never the table's rows.
ALTER TABLE "BrandKit" ADD COLUMN IF NOT EXISTS "email" JSONB;

COMMIT;
