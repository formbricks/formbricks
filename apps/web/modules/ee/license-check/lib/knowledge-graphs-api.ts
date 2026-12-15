import "server-only";

/**
 * The API layer's boundary to the Enterprise Knowledge Graph API-key scopes.
 *
 * OSS code (`modules/api/**`) may reach `modules/ee/**` only through `license-check`. This derives the
 * Knowledge Graph scope names a key carries from its organization access flags; every operation still
 * checks SpiceDB, where those flags are the organization's relations.
 */
export { getApiKeyKnowledgeGraphScopes } from "@/modules/ee/knowledge-graphs/lib/api-key-scopes";
