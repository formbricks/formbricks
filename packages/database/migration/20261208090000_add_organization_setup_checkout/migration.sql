-- ENG-7090: each setup-mode Checkout upgrade is finalized once. Finalizing inserts the session's row
-- before it changes the card or the plan; a second finalize of the same session hits the primary key and
-- does nothing. While the upgrade payment waits for 3D Secure the row keeps that payment's id, so a reload
-- shows the same step again. The previous release neither reads nor writes this table, so a rolling upgrade is safe.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS "OrganizationSetupCheckout" (
    "checkout_session_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "pending_payment_intent_id" TEXT,

    CONSTRAINT "OrganizationSetupCheckout_pkey" PRIMARY KEY ("checkout_session_id")
);

-- The table is new and empty, so a plain index build blocks nothing.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "OrganizationSetupCheckout_organization_id_idx" ON "OrganizationSetupCheckout"("organization_id");

DO $$
BEGIN
  ALTER TABLE "OrganizationSetupCheckout" ADD CONSTRAINT "OrganizationSetupCheckout_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

COMMIT;
