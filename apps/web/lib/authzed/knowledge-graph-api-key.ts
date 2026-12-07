import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { isKnowledgeGraphProjectionSchemaMissing } from "@/lib/authorization/schema-drift";
import { type TAuthzedRelationship, getAuthzedClient } from "./client";
import { isAuthzedEnabled } from "./config";
import { AUTHZED_TARGET_CHUNK_SIZE } from "./constants";
import { readKnowledgeGraphApiKeyRelationships } from "./knowledge-graph-api-key-observation";
import {
  expectedKnowledgeGraphApiKeyRelationships,
  readKnowledgeGraphApiKeySnapshot,
} from "./knowledge-graph-api-key-source";
import {
  type TKnowledgeGraphCredentialRef,
  knowledgeGraphCredentialRelationship,
} from "./knowledge-graph-credential-ref";
import {
  KNOWLEDGE_GRAPH_CREDENTIAL_PROJECTION_TIMEOUT_MS,
  KNOWLEDGE_GRAPH_CREDENTIAL_WRITE_MARGIN_MS,
} from "./knowledge-graph-credential-timeouts";
import { queueAuthzedOutboxEvents } from "./outbox-repository";
import {
  AUTHZED_MAX_RECONCILIATION_PASSES,
  AuthzedProjectionInvalidSourceError,
  AuthzedProjectionUnstableError,
  runBestEffortProjection,
} from "./projection";
import { writeProjectionWithinLock } from "./projection-write-fence";
import { packRelationshipUpdateGroups } from "./relationship-batches";

export { KNOWLEDGE_GRAPH_CREDENTIAL_SAVE_TIMEOUT_MS } from "./knowledge-graph-credential-timeouts";

export type TKnowledgeGraphApiKeyTargets = Readonly<{ apiKeyIds?: ReadonlyArray<string> }>;
export type TKnowledgeGraphApiKeyRepairTargets = TKnowledgeGraphApiKeyTargets &
  Readonly<{
    pruneRefs?: ReadonlyArray<TKnowledgeGraphCredentialRef>;
  }>;

type TRepairScope = Readonly<{ allowedDeletes: ReadonlySet<string>; restoreSource: boolean }>;

const keyOf = ({ resource, relation, subject }: TAuthzedRelationship): string =>
  JSON.stringify([resource.objectType, resource.objectId, relation, subject.objectType, subject.objectId]);

const writeSnapshot = async (
  apiKeyId: string,
  snapshot: Awaited<ReturnType<typeof readKnowledgeGraphApiKeySnapshot>>,
  deadline: number,
  repair?: TRepairScope
) => {
  const client = getAuthzedClient();
  const current = await readKnowledgeGraphApiKeyRelationships(client, apiKeyId);
  const expected = expectedKnowledgeGraphApiKeyRelationships(snapshot);
  const currentKeys = new Set(current.map(keyOf));
  const expectedKeys = new Set(expected.map(keyOf));
  const updates = [
    ...current
      .filter(
        (row) =>
          !expectedKeys.has(keyOf(row)) && (repair === undefined || repair.allowedDeletes.has(keyOf(row)))
      )
      .map((row) => ({ operation: "delete" as const, relationship: row })),
    ...expected
      .filter(
        (row) =>
          !currentKeys.has(keyOf(row)) &&
          (repair === undefined || repair.restoreSource || repair.allowedDeletes.has(keyOf(row)))
      )
      .map((row) => ({ operation: "touch" as const, relationship: row })),
  ];
  await writeProjectionWithinLock(
    client,
    updates.map((update) => [update]),
    deadline,
    KNOWLEDGE_GRAPH_CREDENTIAL_WRITE_MARGIN_MS
  );
};

/**
 * The caller holds this key FOR UPDATE. Reconciliation holds it FOR SHARE through its deadline,
 * so an older pass cannot restore authority after this narrowing. Only lost relations are deleted;
 * additions wait for commit. A separate durable repair survives even if this transaction rolls back.
 */
export const deleteKnowledgeGraphApiKeyRelationshipsBeforeCommit = async (
  tx: Prisma.TransactionClient,
  apiKeyId: string
): Promise<void> => {
  if (!isAuthzedEnabled()) return;
  try {
    const expected = new Set(
      expectedKnowledgeGraphApiKeyRelationships(await readKnowledgeGraphApiKeySnapshot(tx, apiKeyId)).map(
        keyOf
      )
    );
    const lost = (await readKnowledgeGraphApiKeyRelationships(getAuthzedClient(), apiKeyId)).filter(
      (row) => !expected.has(keyOf(row))
    );
    if (lost.length === 0) return;
    // Deliberately uses an independent connection: an event in tx would disappear on rollback after
    // SpiceDB had already narrowed. The outbox has no key FK, and its worker waits for this row lock.
    await queueAuthzedOutboxEvents("knowledge_graph_api_key", [apiKeyId]);
    const client = getAuthzedClient();
    for (const batch of packRelationshipUpdateGroups(
      lost.map((row) => [{ operation: "delete" as const, relationship: row }])
    ))
      await client.writeRelationships(batch);
  } catch (error) {
    if (!isKnowledgeGraphProjectionSchemaMissing(error)) throw error;
  }
};

const reconcileKey = async (apiKeyId: string, repair?: TRepairScope): Promise<number> => {
  for (let pass = 1; pass <= AUTHZED_MAX_RECONCILIATION_PASSES; pass++) {
    const settled = await prisma.$transaction(
      async (tx) => {
        const deadline =
          Date.now() +
          KNOWLEDGE_GRAPH_CREDENTIAL_PROJECTION_TIMEOUT_MS -
          KNOWLEDGE_GRAPH_CREDENTIAL_WRITE_MARGIN_MS;
        const snapshot = await readKnowledgeGraphApiKeySnapshot(tx, apiKeyId);
        try {
          await writeSnapshot(apiKeyId, snapshot, deadline, repair);
        } catch (error) {
          if (!isKnowledgeGraphProjectionSchemaMissing(error)) throw error;
          logger.warn(
            { component: "authzed", projection: "knowledge_graph_api_key" },
            "AuthZed lacks graph credential relations; apply the release schema and source backfill"
          );
          return true;
        }
        return (
          JSON.stringify(snapshot) === JSON.stringify(await readKnowledgeGraphApiKeySnapshot(tx, apiKeyId))
        );
      },
      { maxWait: 5_000, timeout: KNOWLEDGE_GRAPH_CREDENTIAL_PROJECTION_TIMEOUT_MS }
    );
    if (settled) return pass;
  }
  throw new AuthzedProjectionUnstableError();
};

/** A key's named graph edges are owned separately from its generic organization/workspace rights. */
export const reconcileKnowledgeGraphApiKeyRelationships = async (targets: TKnowledgeGraphApiKeyTargets) =>
  runBestEffortProjection("reconcile_knowledge_graph_api_keys", "knowledge_graph_api_key", async () => {
    const apiKeyIds = [...new Set(targets.apiKeyIds ?? [])].toSorted();
    if (apiKeyIds.length > AUTHZED_TARGET_CHUNK_SIZE) throw new AuthzedProjectionInvalidSourceError();
    let passes = 0;
    for (const id of apiKeyIds) passes = Math.max(passes, await reconcileKey(id));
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
      allowed.add(keyOf(knowledgeGraphCredentialRelationship(ref)));
      allowedByKey.set(ref.apiKeyId, allowed);
    }
    const ids = [...new Set([...sourceIds, ...allowedByKey.keys()])].toSorted();
    const sourceKeys = new Set(sourceIds);
    let passes = 0;
    for (const id of ids) {
      passes = Math.max(
        passes,
        await reconcileKey(id, {
          allowedDeletes: allowedByKey.get(id) ?? new Set<string>(),
          restoreSource: sourceKeys.has(id),
        })
      );
    }
    return passes;
  });
