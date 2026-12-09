-- Workflows Part 3, the Schedule trigger (ENG-7795, ADR 0083). Database change 4 of the spec: the
-- "WorkflowSchedule" table, one row per enabled workflow with a Schedule trigger, holding its next-run time.
-- Additive only: the previous release never reads the table. Every statement is guarded, so the file reruns
-- on a database built with `db:push`.
--
-- One transaction, so a failed run leaves nothing behind. The table is new and empty, so its indexes are
-- built plainly and its foreign keys are validated at once: there is nothing to scan.
BEGIN;
SET LOCAL lock_timeout = '1s';

CREATE TABLE IF NOT EXISTS "WorkflowSchedule" (
    "id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "workflowId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "nextRunAt" TIMESTAMP(3) NOT NULL,
    "lastRunId" TEXT,

    CONSTRAINT "WorkflowSchedule_pkey" PRIMARY KEY ("id")
);

-- The table is new and empty, so a plain index build blocks nothing.
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX IF NOT EXISTS "WorkflowSchedule_workflowId_key" ON "WorkflowSchedule"("workflowId");

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "WorkflowSchedule_nextRunAt_idx" ON "WorkflowSchedule"("nextRunAt");

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "WorkflowSchedule_workspaceId_idx" ON "WorkflowSchedule"("workspaceId");

-- The table is new and empty: there is nothing to validate.
DO $$
BEGIN
  ALTER TABLE "WorkflowSchedule" ADD CONSTRAINT "WorkflowSchedule_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "Workflow"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "WorkflowSchedule" ADD CONSTRAINT "WorkflowSchedule_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "WorkflowSchedule" ADD CONSTRAINT "WorkflowSchedule_lastRunId_fkey" FOREIGN KEY ("lastRunId") REFERENCES "WorkflowRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

COMMIT;
