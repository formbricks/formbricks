-- Additive credential metadata. Previous binaries do not read these relationships.
BEGIN;
SET LOCAL lock_timeout = '1s';
DO $$ BEGIN
  CREATE TYPE "KnowledgeGraphGrantPermission" AS ENUM ('read', 'manage');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Live upgrades build this index CONCURRENTLY in the preceding autocommit migration.
-- The guarded definition below is for empty/shadow databases and converges on db:push.
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX IF NOT EXISTS "ApiKey_id_organizationId_key" ON "ApiKey"("id", "organizationId");
CREATE TABLE IF NOT EXISTS "ApiKeyKnowledgeGraphAccess" (
  "apiKeyId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "canCreate" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "ApiKeyKnowledgeGraphAccess_pkey" PRIMARY KEY ("apiKeyId")
);
CREATE TABLE IF NOT EXISTS "ApiKeyKnowledgeGraphGrant" (
  "apiKeyId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "graphId" TEXT NOT NULL,
  "permission" "KnowledgeGraphGrantPermission" NOT NULL,
  CONSTRAINT "ApiKeyKnowledgeGraphGrant_pkey" PRIMARY KEY ("apiKeyId", "graphId")
);
-- New tables have no existing production rows.
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX IF NOT EXISTS "ApiKeyKnowledgeGraphAccess_apiKeyId_organizationId_key"
  ON "ApiKeyKnowledgeGraphAccess"("apiKeyId", "organizationId");
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "ApiKeyKnowledgeGraphGrant_graphId_organizationId_idx"
  ON "ApiKeyKnowledgeGraphGrant"("graphId", "organizationId");
-- squawk-ignore constraint-missing-not-valid, adding-foreign-key-constraint
DO $$ BEGIN
  ALTER TABLE "ApiKeyKnowledgeGraphAccess" ADD CONSTRAINT "ApiKeyKnowledgeGraphAccess_apiKeyId_organizationId_fkey"
    FOREIGN KEY ("apiKeyId", "organizationId") REFERENCES "ApiKey"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
-- squawk-ignore constraint-missing-not-valid, adding-foreign-key-constraint
DO $$ BEGIN
  ALTER TABLE "ApiKeyKnowledgeGraphGrant" ADD CONSTRAINT "ApiKeyKnowledgeGraphGrant_apiKeyId_organizationId_fkey"
    FOREIGN KEY ("apiKeyId", "organizationId") REFERENCES "ApiKeyKnowledgeGraphAccess"("apiKeyId", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
-- squawk-ignore constraint-missing-not-valid, adding-foreign-key-constraint
DO $$ BEGIN
  ALTER TABLE "ApiKeyKnowledgeGraphGrant" ADD CONSTRAINT "ApiKeyKnowledgeGraphGrant_graphId_organizationId_fkey"
    FOREIGN KEY ("graphId", "organizationId") REFERENCES "KnowledgeGraph"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
COMMIT;
