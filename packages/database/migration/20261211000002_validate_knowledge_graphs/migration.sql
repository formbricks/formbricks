-- The backfill has finished. NOT VALID checks protect new writes; validation scans without holding
-- the preceding ACCESS EXCLUSIVE lock, then SET NOT NULL can reuse the validated checks.
SET lock_timeout = '1s';
BEGIN;
DO $$ BEGIN
  ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_knowledgeGraph_required" CHECK ("knowledgeGraphId" IS NOT NULL) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "FeedbackDirectory" ADD CONSTRAINT "FeedbackDirectory_knowledgeGraph_required" CHECK ("knowledgeGraphId" IS NOT NULL) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
COMMIT;
-- Explicit boundaries also release locks when Prisma sends this DO-containing file as one query.
BEGIN;
ALTER TABLE "Workspace" VALIDATE CONSTRAINT "Workspace_knowledgeGraph_required";
COMMIT;
BEGIN;
ALTER TABLE "FeedbackDirectory" VALIDATE CONSTRAINT "FeedbackDirectory_knowledgeGraph_required";
COMMIT;
BEGIN;
ALTER TABLE "Workspace" VALIDATE CONSTRAINT "Workspace_knowledgeGraphId_organizationId_fkey";
COMMIT;
BEGIN;
ALTER TABLE "FeedbackDirectory" VALIDATE CONSTRAINT "FeedbackDirectory_knowledgeGraphId_organizationId_fkey";
COMMIT;
BEGIN;
-- squawk-ignore adding-not-nullable-field
ALTER TABLE "Workspace" ALTER COLUMN "knowledgeGraphId" SET NOT NULL;
-- squawk-ignore adding-not-nullable-field
ALTER TABLE "FeedbackDirectory" ALTER COLUMN "knowledgeGraphId" SET NOT NULL;
COMMIT;

-- Deferred checks allow one atomic reassignment of every workspace and dataset in a connected group.
-- They also cover previous-release assignment writers that know nothing about Knowledge Graphs.
CREATE OR REPLACE FUNCTION knowledge_graph_shared_context() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE workspace_id TEXT; dataset_id TEXT;
BEGIN
  IF TG_TABLE_NAME = 'Workspace' THEN workspace_id := NEW."id";
  ELSIF TG_TABLE_NAME = 'FeedbackDirectory' THEN dataset_id := NEW."id";
  ELSE workspace_id := NEW."workspaceId"; dataset_id := NEW."feedbackDirectoryId";
  END IF;
  -- Match reassignment's row order and hold ownership/context checks through commit. Plain reads
  -- would allow a concurrent assignment insert and a group move to each validate the other's old state.
  PERFORM workspace."id" FROM "Workspace" workspace
    WHERE workspace."id" IN (
      SELECT workspace_id WHERE workspace_id IS NOT NULL
      UNION SELECT link."workspaceId" FROM "FeedbackDirectoryWorkspace" link
        WHERE link."feedbackDirectoryId" = dataset_id
    ) ORDER BY workspace."id" FOR SHARE;
  PERFORM dataset."id" FROM "FeedbackDirectory" dataset
    WHERE dataset."id" IN (
      SELECT dataset_id WHERE dataset_id IS NOT NULL
      UNION SELECT link."feedbackDirectoryId" FROM "FeedbackDirectoryWorkspace" link
        WHERE link."workspaceId" = workspace_id
    ) ORDER BY dataset."id" FOR SHARE;
  PERFORM graph."id" FROM "KnowledgeGraph" graph WHERE graph."id" IN (
    SELECT workspace."knowledgeGraphId" FROM "Workspace" workspace WHERE workspace."id" = workspace_id
    UNION SELECT dataset."knowledgeGraphId" FROM "FeedbackDirectory" dataset WHERE dataset."id" = dataset_id
  ) ORDER BY graph."id" FOR SHARE;
  IF EXISTS (
    SELECT 1 FROM "KnowledgeGraph" graph WHERE graph."archivedAt" IS NOT NULL AND graph."id" IN (
      SELECT workspace."knowledgeGraphId" FROM "Workspace" workspace WHERE workspace."id" = workspace_id
      UNION SELECT dataset."knowledgeGraphId" FROM "FeedbackDirectory" dataset WHERE dataset."id" = dataset_id
    )
  ) THEN
    RAISE EXCEPTION 'Assign an active Knowledge Graph' USING ERRCODE = '23514', CONSTRAINT = 'knowledge_graph_active_assignment';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (
      SELECT link."workspaceId", link."feedbackDirectoryId" FROM "FeedbackDirectoryWorkspace" link WHERE link."workspaceId" = workspace_id
      UNION SELECT link."workspaceId", link."feedbackDirectoryId" FROM "FeedbackDirectoryWorkspace" link WHERE link."feedbackDirectoryId" = dataset_id
    ) link
    JOIN "Workspace" workspace ON workspace."id" = link."workspaceId"
    JOIN "FeedbackDirectory" dataset ON dataset."id" = link."feedbackDirectoryId"
    WHERE workspace."organizationId" <> dataset."organizationId"
       OR workspace."knowledgeGraphId" <> dataset."knowledgeGraphId"
  ) THEN
    RAISE EXCEPTION 'Workspaces sharing a Feedback Dataset must use the same Knowledge Graph; reassign the whole connected group'
      USING ERRCODE = '23514', CONSTRAINT = 'knowledge_graph_shared_context';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS knowledge_graph_shared_context ON "Workspace";
CREATE CONSTRAINT TRIGGER knowledge_graph_shared_context AFTER INSERT OR UPDATE OF "knowledgeGraphId", "organizationId" ON "Workspace"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION knowledge_graph_shared_context();
DROP TRIGGER IF EXISTS knowledge_graph_shared_context ON "FeedbackDirectory";
CREATE CONSTRAINT TRIGGER knowledge_graph_shared_context AFTER INSERT OR UPDATE OF "knowledgeGraphId", "organizationId" ON "FeedbackDirectory"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION knowledge_graph_shared_context();

CREATE OR REPLACE FUNCTION knowledge_graph_archive_references() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "KnowledgeGraph" graph WHERE graph."id" = NEW."id" AND graph."archivedAt" IS NOT NULL AND (
    graph."isDefault" OR EXISTS (SELECT 1 FROM "Workspace" WHERE "knowledgeGraphId" = graph."id")
    OR EXISTS (SELECT 1 FROM "FeedbackDirectory" WHERE "knowledgeGraphId" = graph."id")
  )) THEN
    RAISE EXCEPTION 'Replace all workspace and dataset references before archiving a Knowledge Graph'
      USING ERRCODE = '23514', CONSTRAINT = 'knowledge_graph_archive_references';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS knowledge_graph_archive_references ON "KnowledgeGraph";
CREATE CONSTRAINT TRIGGER knowledge_graph_archive_references AFTER UPDATE OF "archivedAt", "isDefault" ON "KnowledgeGraph"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION knowledge_graph_archive_references();

CREATE OR REPLACE FUNCTION knowledge_graph_require_default() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE organization_id TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN organization_id := OLD."organizationId";
  ELSE organization_id := NEW."organizationId"; END IF;
  IF EXISTS (SELECT 1 FROM "Organization" WHERE "id" = organization_id)
    AND NOT EXISTS (SELECT 1 FROM "KnowledgeGraph" WHERE "organizationId" = organization_id AND "isDefault" AND "archivedAt" IS NULL) THEN
    RAISE EXCEPTION 'An organization must retain an active default Knowledge Graph'
      USING ERRCODE = '23514', CONSTRAINT = 'knowledge_graph_default_required';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS knowledge_graph_require_default ON "KnowledgeGraph";
CREATE CONSTRAINT TRIGGER knowledge_graph_require_default AFTER INSERT OR UPDATE OF "isDefault", "archivedAt" OR DELETE ON "KnowledgeGraph"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION knowledge_graph_require_default();
DROP TRIGGER IF EXISTS knowledge_graph_shared_context ON "FeedbackDirectoryWorkspace";
CREATE CONSTRAINT TRIGGER knowledge_graph_shared_context AFTER INSERT OR UPDATE ON "FeedbackDirectoryWorkspace"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION knowledge_graph_shared_context();
RESET lock_timeout;
