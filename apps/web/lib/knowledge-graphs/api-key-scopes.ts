import type { TApiKeyKnowledgeGraphScope, TAuthenticationApiKey } from "@formbricks/types/auth";

/**
 * The Knowledge Graph scopes an API key holds, from its organization access (`knowledgeGraphs` read and
 * write, like contact directories). Scope availability only: every operation still checks SpiceDB, where
 * the same flags are the organization's `api_key_knowledge_graph_*` relations.
 *
 * Lives in OSS `lib/` rather than behind `license-check`: the API-key auth layer (`modules/api`) calls it,
 * and it is a pure mapping of access flags, not a licensed feature or an entitlement check.
 */
export const getApiKeyKnowledgeGraphScopes = (
  authentication: Pick<TAuthenticationApiKey, "organizationAccess">
): TApiKeyKnowledgeGraphScope[] => {
  const flags = authentication.organizationAccess.knowledgeGraphs;
  if (flags?.write) return ["knowledgeGraphs:read", "knowledgeGraphs:write"];
  return flags?.read ? ["knowledgeGraphs:read"] : [];
};
