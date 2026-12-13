import type { MigrationScript } from "../../src/scripts/migration-runner";

// Frozen pre-family ceilings. Read-only clients stay read-only, and skipConsent clients are excluded.
// Existing consents, refresh tokens, client-credentials scopes and MCP grant permissions stay unchanged.
const MCP_READ_SCOPES = [
  "surveys:read",
  "workflows:read",
  "feedbackRecords:read",
  "responses:read",
  "dashboards:read",
  "audience:read",
  "organization:read",
] as const;
const MCP_WRITE_SCOPES = [
  "surveys:write",
  "workflows:write",
  "feedbackRecords:write",
  "responses:write",
  "dashboards:write",
] as const;

export const grantKnowledgeGraphScopesToClients: MigrationScript = {
  type: "data",
  id: "k44f0984a28976602e0ad29d",
  name: "20261211000014_grant_knowledge_graph_scopes_to_clients",
  run: async ({ tx }) => {
    const readScopes = [...MCP_READ_SCOPES];
    const writeScopes = [...MCP_WRITE_SCOPES];
    const readAdded = await tx.$executeRaw`
 UPDATE "oauthClient" SET "scopes"="scopes" || ARRAY['knowledgeGraphs:read']::TEXT[],"updatedAt"=NOW()
 WHERE "scopes" && ${readScopes}::TEXT[] AND NOT('knowledgeGraphs:read'=ANY("scopes")) AND "skipConsent" IS NOT TRUE
 `;
    const writeAdded = await tx.$executeRaw`
 UPDATE "oauthClient" SET "scopes"="scopes" || ARRAY['knowledgeGraphs:write']::TEXT[],"updatedAt"=NOW()
 WHERE "scopes" && ${writeScopes}::TEXT[] AND NOT('knowledgeGraphs:write'=ANY("scopes")) AND "skipConsent" IS NOT TRUE
 `;
    console.log(
      `ENG-7748 Knowledge Graph client ceilings: ${JSON.stringify({ readAdded: Number(readAdded), writeAdded: Number(writeAdded) })}`
    );
  },
};
