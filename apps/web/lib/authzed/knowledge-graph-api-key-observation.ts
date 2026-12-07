import "server-only";
import type { TAuthzedClient } from "./client";
import { readAllRelationships } from "./relationship-reads";

/** Observe each namespace separately so its existing per-read bound stays meaningful. */
export const readKnowledgeGraphApiKeyRelationships = async (
  client: Pick<TAuthzedClient, "readRelationships">,
  apiKeyId: string
) => {
  const subject = { objectType: "api_key", objectId: apiKeyId };
  const observed = await Promise.all(
    (["knowledge_graph", "knowledge_graph_organization"] as const).map((resourceType) =>
      readAllRelationships(client, { resourceType, subject })
    )
  );
  return observed.flatMap(({ relationships }) => relationships);
};
