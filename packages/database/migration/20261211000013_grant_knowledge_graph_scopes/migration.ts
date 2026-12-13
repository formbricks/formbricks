import type { MigrationScript } from "../../src/scripts/migration-runner";

// Repair existing resource ceilings. This grants no token and no MCP grant `knowledgeGraphs` permission.
const KNOWLEDGE_GRAPH_SCOPES = ["knowledgeGraphs:read", "knowledgeGraphs:write"] as const;

export const grantKnowledgeGraphScopes: MigrationScript = {
  type: "data",
  id: "kae2d904182c3e81447d5802",
  name: "20261211000013_grant_knowledge_graph_scopes",
  run: async ({ tx }) => {
    const scopes = [...KNOWLEDGE_GRAPH_SCOPES];
    const updated = await tx.$executeRaw`
 UPDATE "oauthResource" SET "allowedScopes"="allowedScopes" || ARRAY(
 SELECT missing FROM unnest(${scopes}::TEXT[]) AS missing WHERE NOT(missing=ANY("allowedScopes"))
 ),"updatedAt"=NOW()
 WHERE "identifier" LIKE '%/api/mcp' AND NOT("allowedScopes" @> ${scopes}::TEXT[])
 `;
    console.log(`ENG-7748 Knowledge Graph resource ceilings: ${Number(updated)}`);
  },
};
