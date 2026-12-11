import "server-only";
import type { Prisma } from "@formbricks/database/prisma";
import { AUTHZED_TARGET_CHUNK_SIZE } from "./constants";
import { readKnowledgeGraphCredentialRelationships } from "./knowledge-graph-credential-observation";
import {
  deleteLostKnowledgeGraphCredentialRelationshipsBeforeCommit,
  knowledgeGraphRelationshipKey,
  reconcileKnowledgeGraphCredential,
} from "./knowledge-graph-credential-projection";
import { type TKnowledgeGraphMcpRef, knowledgeGraphMcpRelationship } from "./knowledge-graph-mcp-ref";
import {
  expectedKnowledgeGraphMcpRelationships,
  readKnowledgeGraphMcpSnapshot,
} from "./knowledge-graph-mcp-source";
import { AuthzedProjectionInvalidSourceError, runBestEffortProjection } from "./projection";

export type TKnowledgeGraphMcpTargets = Readonly<{ grantIds?: ReadonlyArray<string> }>;
export type TKnowledgeGraphMcpRepairTargets = TKnowledgeGraphMcpTargets &
  Readonly<{ sourceOrganizationId?: string; pruneRefs?: ReadonlyArray<TKnowledgeGraphMcpRef> }>;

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

/** Restore source selections independently; prune only exact relations approved by the caller's scope and budget. */
export const repairKnowledgeGraphMcpRelationships = (targets: TKnowledgeGraphMcpRepairTargets) =>
  runBestEffortProjection("repair_knowledge_graph_mcp", "knowledge_graph_mcp", async () => {
    const sourceIds = targets.grantIds ?? [];
    const refs = targets.pruneRefs ?? [];
    if (sourceIds.length && !targets.sourceOrganizationId) throw new AuthzedProjectionInvalidSourceError();
    if (sourceIds.length > AUTHZED_TARGET_CHUNK_SIZE || refs.length > AUTHZED_TARGET_CHUNK_SIZE)
      throw new AuthzedProjectionInvalidSourceError();
    const allowedByGrant = new Map<string, Set<string>>();
    for (const ref of refs) {
      const allowed = allowedByGrant.get(ref.grantId) ?? new Set<string>();
      allowed.add(knowledgeGraphRelationshipKey(knowledgeGraphMcpRelationship(ref)));
      allowedByGrant.set(ref.grantId, allowed);
    }
    const restore = new Set(sourceIds);
    const config = {
      ...mcpProjection,
      restorableRelationships: (snapshot: Awaited<ReturnType<typeof readKnowledgeGraphMcpSnapshot>>) =>
        expectedKnowledgeGraphMcpRelationships(
          snapshot
            ? {
                ...snapshot,
                access: snapshot.access.filter(
                  ({ organizationId }) => organizationId === targets.sourceOrganizationId
                ),
                grants: snapshot.grants.filter(
                  ({ organizationId }) => organizationId === targets.sourceOrganizationId
                ),
              }
            : null
        ),
    };
    let passes = 0;
    for (const id of [...new Set([...sourceIds, ...allowedByGrant.keys()])].toSorted()) {
      passes = Math.max(
        passes,
        await reconcileKnowledgeGraphCredential(config, id, {
          restoreSource: restore.has(id),
          allowedDeletes: allowedByGrant.get(id) ?? new Set<string>(),
        })
      );
    }
    return passes;
  });
