-- New object types require the release-matched outbox worker; older workers can dead-letter them.
-- They project only the new Knowledge Graph definitions, never existing organization edges.
BEGIN;
SET LOCAL lock_timeout = '1s';
DROP TRIGGER IF EXISTS "authzed_projection_knowledge_graph" ON "KnowledgeGraph";
CREATE TRIGGER "authzed_projection_knowledge_graph"
AFTER INSERT OR DELETE OR UPDATE OF "organizationId", "archivedAt" ON "KnowledgeGraph"
FOR EACH ROW EXECUTE FUNCTION enqueue_authzed_projection('knowledge_graph', 'id', '');

DROP TRIGGER IF EXISTS "authzed_projection_knowledge_graph_organization" ON "Organization";
CREATE TRIGGER "authzed_projection_knowledge_graph_organization"
AFTER INSERT OR DELETE ON "Organization"
FOR EACH ROW EXECUTE FUNCTION enqueue_authzed_projection('knowledge_graph_organization', 'id', '');
COMMIT;
