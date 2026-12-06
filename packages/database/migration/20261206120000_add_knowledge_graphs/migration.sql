-- AI Taxonomy 2: additive shape and rolling-writer defaults. Backfill and validation are separate,
-- so existing Workspace/FeedbackDirectory tables are not scanned while holding this DDL lock.
BEGIN;
SET LOCAL lock_timeout = '1s';

CREATE TABLE IF NOT EXISTS "KnowledgeGraph" (
  "id" TEXT PRIMARY KEY,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  "organizationId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1 CHECK ("revision" > 0),
  "document" JSONB NOT NULL DEFAULT '{"schemaVersion":1,"sections":[]}',
  "isDefault" BOOLEAN NOT NULL DEFAULT false,
  "creationKey" TEXT,
  "creationHash" TEXT,
  "archivedAt" TIMESTAMP(3)
);
CREATE TABLE IF NOT EXISTS "KnowledgeGraphRevision" (
  "graphId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "document" JSONB NOT NULL,
  PRIMARY KEY ("graphId", "revision")
);
-- All these indexes belong to new, empty tables.
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX IF NOT EXISTS "KnowledgeGraph_id_organizationId_key" ON "KnowledgeGraph" ("id", "organizationId");
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX IF NOT EXISTS "KnowledgeGraph_organizationId_name_key" ON "KnowledgeGraph" ("organizationId", "name");
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX IF NOT EXISTS "KnowledgeGraph_organizationId_creationKey_key" ON "KnowledgeGraph" ("organizationId", "creationKey");
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX IF NOT EXISTS "KnowledgeGraph_one_default" ON "KnowledgeGraph" ("organizationId") WHERE "isDefault";
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "KnowledgeGraph_organizationId_archivedAt_idx" ON "KnowledgeGraph" ("organizationId", "archivedAt");
DO $$ BEGIN
  ALTER TABLE "KnowledgeGraph" ADD CONSTRAINT "KnowledgeGraph_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "KnowledgeGraphRevision" ADD CONSTRAINT "KnowledgeGraphRevision_graphId_fkey"
    FOREIGN KEY ("graphId") REFERENCES "KnowledgeGraph" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "Workspace" ADD COLUMN IF NOT EXISTS "knowledgeGraphId" TEXT;
ALTER TABLE "FeedbackDirectory" ADD COLUMN IF NOT EXISTS "knowledgeGraphId" TEXT;
DO $$ BEGIN
  ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_knowledgeGraphId_organizationId_fkey"
    FOREIGN KEY ("knowledgeGraphId", "organizationId") REFERENCES "KnowledgeGraph" ("id", "organizationId")
    ON DELETE NO ACTION ON UPDATE CASCADE NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "FeedbackDirectory" ADD CONSTRAINT "FeedbackDirectory_knowledgeGraphId_organizationId_fkey"
    FOREIGN KEY ("knowledgeGraphId", "organizationId") REFERENCES "KnowledgeGraph" ("id", "organizationId")
    ON DELETE NO ACTION ON UPDATE CASCADE NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE OR REPLACE FUNCTION knowledge_graph_capture_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."revision" <> OLD."revision" + 1 THEN
    RAISE EXCEPTION 'Knowledge Graph writes must advance one complete revision' USING ERRCODE = '23514';
  END IF;
  INSERT INTO "KnowledgeGraphRevision" ("graphId", "revision", "document")
    VALUES (NEW."id", NEW."revision", NEW."document");
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS knowledge_graph_capture_revision ON "KnowledgeGraph";
CREATE TRIGGER knowledge_graph_capture_revision AFTER INSERT OR UPDATE OF "revision", "document" ON "KnowledgeGraph"
  FOR EACH ROW EXECUTE FUNCTION knowledge_graph_capture_revision();

CREATE OR REPLACE FUNCTION ensure_default_knowledge_graph(organization_id TEXT) RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE graph_id TEXT;
BEGIN
  -- Graph-management transactions lock this parent FOR UPDATE. Old writers must wait for a default
  -- replacement too, so they cannot attach a workspace to a graph being archived.
  PERFORM "id" FROM "Organization" WHERE "id" = organization_id FOR KEY SHARE;
  SELECT "id" INTO graph_id FROM "KnowledgeGraph" WHERE "organizationId" = organization_id AND "isDefault";
  IF graph_id IS NULL THEN
    -- Deterministic, cuid2-shaped identity for the migration/default only; unrelated to graph labels.
    graph_id := 'k' || substr(md5(organization_id), 1, 23);
    INSERT INTO "KnowledgeGraph" ("id", "updated_at", "organizationId", "name", "isDefault")
      VALUES (graph_id, CURRENT_TIMESTAMP, organization_id, 'Default Knowledge Graph', true)
      ON CONFLICT ("organizationId") WHERE "isDefault" DO NOTHING;
    SELECT "id" INTO graph_id FROM "KnowledgeGraph" WHERE "organizationId" = organization_id AND "isDefault";
  END IF;
  RETURN graph_id;
END $$;
CREATE OR REPLACE FUNCTION knowledge_graph_default_for_organization() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ensure_default_knowledge_graph(NEW."id");
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS knowledge_graph_default_for_organization ON "Organization";
CREATE TRIGGER knowledge_graph_default_for_organization AFTER INSERT ON "Organization"
  FOR EACH ROW EXECUTE FUNCTION knowledge_graph_default_for_organization();

CREATE OR REPLACE FUNCTION knowledge_graph_fill_default() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."knowledgeGraphId" IS NULL THEN
    NEW."knowledgeGraphId" := ensure_default_knowledge_graph(NEW."organizationId");
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS knowledge_graph_fill_default ON "Workspace";
CREATE TRIGGER knowledge_graph_fill_default BEFORE INSERT OR UPDATE OF "knowledgeGraphId" ON "Workspace"
  FOR EACH ROW EXECUTE FUNCTION knowledge_graph_fill_default();
DROP TRIGGER IF EXISTS knowledge_graph_fill_default ON "FeedbackDirectory";
CREATE TRIGGER knowledge_graph_fill_default BEFORE INSERT OR UPDATE OF "knowledgeGraphId" ON "FeedbackDirectory"
  FOR EACH ROW EXECUTE FUNCTION knowledge_graph_fill_default();
COMMIT;
