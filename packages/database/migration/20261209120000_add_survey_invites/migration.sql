-- Workflows Part 3, survey invites (ENG-7789, ADRs 0091, 0092, 0075). Database change 1 of the spec: the
-- "SurveyInvite" table, its indexes and its unique rule on survey and external reference. Additive only: the
-- previous release never reads the table. Every statement is guarded, so the file reruns on a database built
-- with `db:push`.
--
-- One transaction, so a failed run leaves nothing behind. The table is new and empty, so its indexes are
-- built plainly and its foreign keys are validated at once: there is nothing to scan.
BEGIN;
SET LOCAL lock_timeout = '1s';

DO $$
BEGIN
  CREATE TYPE "SurveyInviteSource" AS ENUM ('api', 'workflow');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "SurveyInvite" (
    "id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "surveyId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenEncrypted" TEXT NOT NULL,
    "embeddedData" JSONB NOT NULL DEFAULT '{}',
    "contactId" TEXT,
    "externalReference" TEXT,
    "expiresAt" TIMESTAMP(3),
    "openedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "source" "SurveyInviteSource" NOT NULL,
    "workflowId" TEXT,

    CONSTRAINT "SurveyInvite_pkey" PRIMARY KEY ("id")
);

-- The table is new and empty, so a plain index build blocks nothing.
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX IF NOT EXISTS "SurveyInvite_tokenHash_key" ON "SurveyInvite"("tokenHash");

-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX IF NOT EXISTS "SurveyInvite_surveyId_externalReference_key" ON "SurveyInvite"("surveyId", "externalReference");

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "SurveyInvite_surveyId_created_at_id_idx" ON "SurveyInvite"("surveyId", "created_at", "id");

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "SurveyInvite_contactId_created_at_idx" ON "SurveyInvite"("contactId", "created_at");

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "SurveyInvite_workflowId_idx" ON "SurveyInvite"("workflowId");

-- Deleting a workspace or an organization cascades here; without this index Postgres scans every invite.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "SurveyInvite_workspaceId_idx" ON "SurveyInvite"("workspaceId");

-- The table is new and empty: there is nothing to validate.
DO $$
BEGIN
  ALTER TABLE "SurveyInvite" ADD CONSTRAINT "SurveyInvite_surveyId_fkey" FOREIGN KEY ("surveyId") REFERENCES "Survey"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "SurveyInvite" ADD CONSTRAINT "SurveyInvite_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "SurveyInvite" ADD CONSTRAINT "SurveyInvite_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "SurveyInvite" ADD CONSTRAINT "SurveyInvite_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "Workflow"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

COMMIT;
