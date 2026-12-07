import "server-only";
import type { Prisma } from "@formbricks/database/prisma";
import { AUTHZED_TARGET_CHUNK_SIZE } from "./constants";
import { readKnowledgeGraphCredentialRelationships } from "./knowledge-graph-credential-observation";
import {
  deleteLostKnowledgeGraphCredentialRelationshipsBeforeCommit,
  reconcileKnowledgeGraphCredential,
} from "./knowledge-graph-credential-projection";
import {
  expectedKnowledgeGraphMcpRelationships,
  readKnowledgeGraphMcpSnapshot,
} from "./knowledge-graph-mcp-source";
import { AuthzedProjectionInvalidSourceError, runBestEffortProjection } from "./projection";

export type TKnowledgeGraphMcpTargets = Readonly<{ grantIds?: ReadonlyArray<string> }>;

const mcpProjection = {
  targetType: "knowledge_graph_mcp" as const,
  readSnapshot: readKnowledgeGraphMcpSnapshot,
  relationships: expectedKnowledgeGraphMcpRelationships,
  observe: (client: Parameters<typeof readKnowledgeGraphCredentialRelationships>[0], grantId: string) =>
    readKnowledgeGraphCredentialRelationships(client, { objectType: "mcp_grant", objectId: grantId }),
};

/** The issuer holds the global connection FOR UPDATE, including changes scoped to one organization. */
export const deleteKnowledgeGraphMcpRelationshipsBeforeCommit = (
  tx: Prisma.TransactionClient,
  grantId: string
) => deleteLostKnowledgeGraphCredentialRelationshipsBeforeCommit(mcpProjection, tx, grantId);

export const reconcileKnowledgeGraphMcpRelationships = (targets: TKnowledgeGraphMcpTargets) =>
  runBestEffortProjection("reconcile_knowledge_graph_mcp", "knowledge_graph_mcp", async () => {
    const ids = [...new Set(targets.grantIds ?? [])].toSorted();
    if (ids.length > AUTHZED_TARGET_CHUNK_SIZE) throw new AuthzedProjectionInvalidSourceError();
    let passes = 0;
    for (const id of ids)
      passes = Math.max(passes, await reconcileKnowledgeGraphCredential(mcpProjection, id));
    return passes;
  });
