-- Additive named graph reach. Existing OAuth scopes and grant permissions confer no graph access.
BEGIN;
SET LOCAL lock_timeout = '1s';
CREATE TABLE IF NOT EXISTS "McpKnowledgeGraphAccess" (
  "grantId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "canCreate" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "McpKnowledgeGraphAccess_pkey" PRIMARY KEY ("grantId", "organizationId")
);
CREATE TABLE IF NOT EXISTS "McpKnowledgeGraphGrant" (
  "grantId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "graphId" TEXT NOT NULL,
  "permission" "KnowledgeGraphGrantPermission" NOT NULL,
  CONSTRAINT "McpKnowledgeGraphGrant_pkey" PRIMARY KEY ("grantId", "graphId")
);
-- New tables have no existing production rows.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "McpKnowledgeGraphAccess_organizationId_grantId_idx"
  ON "McpKnowledgeGraphAccess"("organizationId", "grantId");
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "McpKnowledgeGraphGrant_graphId_organizationId_idx"
  ON "McpKnowledgeGraphGrant"("graphId", "organizationId");
-- squawk-ignore constraint-missing-not-valid, adding-foreign-key-constraint
DO $$ BEGIN
  ALTER TABLE "McpKnowledgeGraphAccess" ADD CONSTRAINT "McpKnowledgeGraphAccess_grantId_fkey"
    FOREIGN KEY ("grantId") REFERENCES "McpGrant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
-- squawk-ignore constraint-missing-not-valid, adding-foreign-key-constraint
DO $$ BEGIN
  ALTER TABLE "McpKnowledgeGraphAccess" ADD CONSTRAINT "McpKnowledgeGraphAccess_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
-- squawk-ignore constraint-missing-not-valid, adding-foreign-key-constraint
DO $$ BEGIN
  ALTER TABLE "McpKnowledgeGraphGrant" ADD CONSTRAINT "McpKnowledgeGraphGrant_grantId_organizationId_fkey"
    FOREIGN KEY ("grantId", "organizationId") REFERENCES "McpKnowledgeGraphAccess"("grantId", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
-- squawk-ignore constraint-missing-not-valid, adding-foreign-key-constraint
DO $$ BEGIN
  ALTER TABLE "McpKnowledgeGraphGrant" ADD CONSTRAINT "McpKnowledgeGraphGrant_graphId_organizationId_fkey"
    FOREIGN KEY ("graphId", "organizationId") REFERENCES "KnowledgeGraph"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
-- These events project new graph namespaces; older workers may dead-letter them. Use the coordinated upgrade guide.
DROP TRIGGER IF EXISTS "authzed_projection_graph_mcp_access" ON "McpKnowledgeGraphAccess";
CREATE TRIGGER "authzed_projection_graph_mcp_access"
AFTER INSERT OR UPDATE OR DELETE ON "McpKnowledgeGraphAccess"
FOR EACH ROW EXECUTE FUNCTION enqueue_authzed_projection('knowledge_graph_mcp', 'grantId', '');
DROP TRIGGER IF EXISTS "authzed_projection_graph_mcp_grant" ON "McpKnowledgeGraphGrant";
CREATE TRIGGER "authzed_projection_graph_mcp_grant"
AFTER INSERT OR UPDATE OR DELETE ON "McpKnowledgeGraphGrant"
FOR EACH ROW EXECUTE FUNCTION enqueue_authzed_projection('knowledge_graph_mcp', 'grantId', '');
DROP TRIGGER IF EXISTS "authzed_projection_graph_mcp_deleted" ON "McpGrant";
CREATE TRIGGER "authzed_projection_graph_mcp_deleted"
AFTER DELETE ON "McpGrant"
FOR EACH ROW EXECUTE FUNCTION enqueue_authzed_projection('knowledge_graph_mcp', 'id', '');
COMMIT;
