import "server-only";
import type { Prisma } from "@formbricks/database/prisma";
import { AUTHZED_TARGET_CHUNK_SIZE } from "./constants";
import {
  expectedKnowledgeGraphApiKeyRelationships,
  readKnowledgeGraphApiKeySnapshot,
} from "./knowledge-graph-api-key-source";
import { readKnowledgeGraphApiKeyRelationships } from "./knowledge-graph-credential-observation";
import {
  deleteLostKnowledgeGraphCredentialRelationshipsBeforeCommit,
  knowledgeGraphRelationshipKey,
  reconcileKnowledgeGraphCredential,
} from "./knowledge-graph-credential-projection";
import {
  type TKnowledgeGraphCredentialRef,
  knowledgeGraphCredentialRelationship,
} from "./knowledge-graph-credential-ref";
import { AuthzedProjectionInvalidSourceError, runBestEffortProjection } from "./projection";

export { KNOWLEDGE_GRAPH_CREDENTIAL_SAVE_TIMEOUT_MS } from "./knowledge-graph-credential-timeouts";

export type TKnowledgeGraphApiKeyTargets = Readonly<{ apiKeyIds?: ReadonlyArray<string> }>;
export type TKnowledgeGraphApiKeyRepairTargets = TKnowledgeGraphApiKeyTargets &
  Readonly<{ pruneRefs?: ReadonlyArray<TKnowledgeGraphCredentialRef> }>;

const apiKeyProjection = {
  targetType: "knowledge_graph_api_key" as const,
  readSnapshot: readKnowledgeGraphApiKeySnapshot,
  relationships: expectedKnowledgeGraphApiKeyRelationships,
  observe: readKnowledgeGraphApiKeyRelationships,
};

/** The caller holds the key FOR UPDATE; only lost authority is deleted before commit. */
export const deleteKnowledgeGraphApiKeyRelationshipsBeforeCommit = (
  tx: Prisma.TransactionClient,
  apiKeyId: string
): Promise<void> =>
  deleteLostKnowledgeGraphCredentialRelationshipsBeforeCommit(apiKeyProjection, tx, apiKeyId);

/** A key's named graph edges are owned separately from its generic organization/workspace rights. */
export const reconcileKnowledgeGraphApiKeyRelationships = async (targets: TKnowledgeGraphApiKeyTargets) =>
  runBestEffortProjection("reconcile_knowledge_graph_api_keys", "knowledge_graph_api_key", async () => {
    const apiKeyIds = [...new Set(targets.apiKeyIds ?? [])].toSorted();
    if (apiKeyIds.length > AUTHZED_TARGET_CHUNK_SIZE) throw new AuthzedProjectionInvalidSourceError();
    let passes = 0;
    for (const id of apiKeyIds)
      passes = Math.max(passes, await reconcileKnowledgeGraphCredential(apiKeyProjection, id));
    return passes;
  });

/**
 * Operator repair restores valid source edges, but deletes only the exact orphan relations approved
 * by its scope and prune budget. Reconciling the whole credential here would silently delete orphan
 * grants outside the observed organization, or before a full sweep has decided its cleanup budget.
 */
export const repairKnowledgeGraphApiKeyRelationships = async (targets: TKnowledgeGraphApiKeyRepairTargets) =>
  runBestEffortProjection("repair_knowledge_graph_api_keys", "knowledge_graph_api_key", async () => {
    const sourceIds = targets.apiKeyIds ?? [];
    const pruneRefs = targets.pruneRefs ?? [];
    if (sourceIds.length > AUTHZED_TARGET_CHUNK_SIZE || pruneRefs.length > AUTHZED_TARGET_CHUNK_SIZE) {
      throw new AuthzedProjectionInvalidSourceError();
    }
    const allowedByKey = new Map<string, Set<string>>();
    for (const ref of pruneRefs) {
      const allowed = allowedByKey.get(ref.apiKeyId) ?? new Set<string>();
      allowed.add(knowledgeGraphRelationshipKey(knowledgeGraphCredentialRelationship(ref)));
      allowedByKey.set(ref.apiKeyId, allowed);
    }
    const ids = [...new Set([...sourceIds, ...allowedByKey.keys()])].toSorted();
    const sourceKeys = new Set(sourceIds);
    let passes = 0;
    for (const id of ids) {
      passes = Math.max(
        passes,
        await reconcileKnowledgeGraphCredential(apiKeyProjection, id, {
          allowedDeletes: allowedByKey.get(id) ?? new Set<string>(),
          restoreSource: sourceKeys.has(id),
        })
      );
    }
    return passes;
  });
