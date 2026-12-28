-- ENG-7531: hold the generated setup token until the first administrator exists.
--
-- A fresh self-hosted instance generates a token at boot, prints it to the container's console and asks
-- for it before anyone can create the first administrator. Every replica and every restart has to agree on
-- one value, so it lives here, encrypted with ENCRYPTION_KEY. The row is deleted in the transaction that
-- writes the "InstanceSetup" marker.
--
-- Not a column on "InstanceSetup": the existence of that row means "setup is done". Additive: pods of the
-- previous release never read this table, so a rolling upgrade is safe. `IF NOT EXISTS` keeps the file
-- rerunnable on a database built with `db:push`.

CREATE TABLE IF NOT EXISTS "InstanceSetupToken" (
    "id" TEXT NOT NULL DEFAULT 'instance',
    "encryptedToken" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InstanceSetupToken_pkey" PRIMARY KEY ("id")
);
