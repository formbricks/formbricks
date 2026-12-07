-- ENG-7599 / ADR 0065: the TOTP time step of the last authenticator code accepted for this enrollment.
-- The verify hook claims a step with `UPDATE … WHERE "lastAcceptedStep" IS NULL OR "lastAcceptedStep" < $step`,
-- so a code that was already accepted is refused.
--
-- Nullable with no default: metadata only, so the ACCESS EXCLUSIVE lock is held for an instant.
-- Rolling-upgrade safe: the previous release neither reads nor writes the column, and NULL means
-- "no step claimed yet", so rows it creates are claimable.

BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "TwoFactor" ADD COLUMN IF NOT EXISTS "lastAcceptedStep" INTEGER;
COMMIT;
