-- Whether respondent emails (follow-ups, the link-survey verification email, workflow Send email) print
-- "This email was sent via Formbricks" is one setting per organization (ADR 0097), beside the link and in-app
-- survey branding. Every organization starts with it shown; hiding it needs the remove-branding licence.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- A constant default: Postgres stores it in the catalog, so the column doesn't rewrite the table.
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "emailBranding" BOOLEAN NOT NULL DEFAULT true;

COMMIT;
