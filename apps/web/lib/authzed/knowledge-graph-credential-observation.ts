import "server-only";
import type { TAuthzedClient } from "./client";
import { readAllRelationships } from "./relationship-reads";

/** Observe each namespace separately so its existing per-read bound stays meaningful. */
export const readKnowledgeGraphCredentialRelationships = async (
  client: Pick<TAuthzedClient, "readRelationships">,
  subject: Readonly<{ objectType: "api_key" | "mcp_grant"; objectId: string }>
) => {
  const observed = await Promise.all(
    (["knowledge_graph", "knowledge_graph_organization"] as const).map((resourceType) =>
      readAllRelationships(client, { resourceType, subject })
    )
  );
  return observed.flatMap(({ relationships }) => relationships);
};

export const readKnowledgeGraphApiKeyRelationships = (
  client: Pick<TAuthzedClient, "readRelationships">,
  apiKeyId: string
) => readKnowledgeGraphCredentialRelationships(client, { objectType: "api_key", objectId: apiKeyId });
