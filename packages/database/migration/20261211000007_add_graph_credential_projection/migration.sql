-- This new target type requires the release-matched outbox worker; stop older workers before migration.
BEGIN;
SET LOCAL lock_timeout = '1s';
DROP TRIGGER IF EXISTS "authzed_projection_graph_api_key_access" ON "ApiKeyKnowledgeGraphAccess";
CREATE TRIGGER "authzed_projection_graph_api_key_access"
AFTER INSERT OR UPDATE OR DELETE ON "ApiKeyKnowledgeGraphAccess"
FOR EACH ROW EXECUTE FUNCTION enqueue_authzed_projection('knowledge_graph_api_key', 'apiKeyId', '');
DROP TRIGGER IF EXISTS "authzed_projection_graph_api_key_grant" ON "ApiKeyKnowledgeGraphGrant";
CREATE TRIGGER "authzed_projection_graph_api_key_grant"
AFTER INSERT OR UPDATE OR DELETE ON "ApiKeyKnowledgeGraphGrant"
FOR EACH ROW EXECUTE FUNCTION enqueue_authzed_projection('knowledge_graph_api_key', 'apiKeyId', '');
DROP TRIGGER IF EXISTS "authzed_projection_graph_api_key_deleted" ON "ApiKey";
CREATE TRIGGER "authzed_projection_graph_api_key_deleted"
AFTER DELETE ON "ApiKey"
FOR EACH ROW EXECUTE FUNCTION enqueue_authzed_projection('knowledge_graph_api_key', 'id', '');
COMMIT;
