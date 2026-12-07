import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { isKnowledgeGraphProjectionSchemaMissing } from "@/lib/authorization/schema-drift";
import { type TAuthzedClient, type TAuthzedRelationship, getAuthzedClient } from "./client";
import { isAuthzedEnabled } from "./config";
import {
  KNOWLEDGE_GRAPH_CREDENTIAL_PROJECTION_TIMEOUT_MS,
  KNOWLEDGE_GRAPH_CREDENTIAL_WRITE_MARGIN_MS,
} from "./knowledge-graph-credential-timeouts";
import { queueAuthzedOutboxEvents } from "./outbox-repository";
import type { TAuthzedOutboxTargetType } from "./outbox-types";
import { AUTHZED_MAX_RECONCILIATION_PASSES, AuthzedProjectionUnstableError } from "./projection";
import { writeProjectionWithinLock } from "./projection-write-fence";
import { packRelationshipUpdateGroups } from "./relationship-batches";

/** Source-specific readers share one row-lock, narrowing and deadline protocol. */
export type TKnowledgeGraphCredentialProjection<TSnapshot> = Readonly<{
  targetType: TAuthzedOutboxTargetType;
  readSnapshot: (tx: Prisma.TransactionClient, credentialId: string) => Promise<TSnapshot>;
  relationships: (snapshot: TSnapshot) => ReadonlyArray<TAuthzedRelationship>;
  /** Optional operator scope; expected-source validation still sees every relationship. */
  restorableRelationships?: (snapshot: TSnapshot) => ReadonlyArray<TAuthzedRelationship>;
  observe: (client: TAuthzedClient, credentialId: string) => Promise<ReadonlyArray<TAuthzedRelationship>>;
}>;

export type TKnowledgeGraphCredentialRepairScope = Readonly<{
  allowedDeletes: ReadonlySet<string>;
  restoreSource: boolean;
}>;

export const knowledgeGraphRelationshipKey = ({
  resource,
  relation,
  subject,
}: TAuthzedRelationship): string =>
  JSON.stringify([resource.objectType, resource.objectId, relation, subject.objectType, subject.objectId]);

const writeSnapshot = async <TSnapshot>(
  config: TKnowledgeGraphCredentialProjection<TSnapshot>,
  credentialId: string,
  snapshot: TSnapshot,
  deadline: number,
  repair?: TKnowledgeGraphCredentialRepairScope
) => {
  const client = getAuthzedClient();
  const current = await config.observe(client, credentialId);
  const expected = config.relationships(snapshot);
  const currentKeys = new Set(current.map(knowledgeGraphRelationshipKey));
  const expectedKeys = new Set(expected.map(knowledgeGraphRelationshipKey));
  const restorableKeys = config.restorableRelationships
    ? new Set(config.restorableRelationships(snapshot).map(knowledgeGraphRelationshipKey))
    : undefined;
  const updates = [
    ...current
      .filter(
        (row) =>
          !expectedKeys.has(knowledgeGraphRelationshipKey(row)) &&
          (repair === undefined || repair.allowedDeletes.has(knowledgeGraphRelationshipKey(row)))
      )
      .map((row) => ({ operation: "delete" as const, relationship: row })),
    ...expected
      .filter(
        (row) =>
          !currentKeys.has(knowledgeGraphRelationshipKey(row)) &&
          (repair === undefined ||
            (repair.restoreSource &&
              (!restorableKeys || restorableKeys.has(knowledgeGraphRelationshipKey(row)))) ||
            repair.allowedDeletes.has(knowledgeGraphRelationshipKey(row)))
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
 * The caller holds this credential FOR UPDATE. Reconciliation holds it FOR SHARE through its deadline,
 * so an older pass cannot restore authority after this narrowing. Only lost relations are deleted;
 * additions wait for commit. A separate durable repair survives even if this transaction rolls back.
 */
export const deleteLostKnowledgeGraphCredentialRelationshipsBeforeCommit = async <TSnapshot>(
  config: TKnowledgeGraphCredentialProjection<TSnapshot>,
  tx: Prisma.TransactionClient,
  credentialId: string
): Promise<void> => {
  if (!isAuthzedEnabled()) return;
  try {
    const expected = new Set(
      config.relationships(await config.readSnapshot(tx, credentialId)).map(knowledgeGraphRelationshipKey)
    );
    const lost = (await config.observe(getAuthzedClient(), credentialId)).filter(
      (row) => !expected.has(knowledgeGraphRelationshipKey(row))
    );
    if (lost.length === 0) return;
    // Deliberately uses an independent connection: an event in tx would disappear on rollback after
    // SpiceDB had already narrowed. The outbox has no credential FK, and its worker waits for this row lock.
    await queueAuthzedOutboxEvents(config.targetType, [credentialId]);
    const client = getAuthzedClient();
    for (const batch of packRelationshipUpdateGroups(
      lost.map((row) => [{ operation: "delete" as const, relationship: row }])
    ))
      await client.writeRelationships(batch);
  } catch (error) {
    if (!isKnowledgeGraphProjectionSchemaMissing(error)) throw error;
  }
};

export const reconcileKnowledgeGraphCredential = async <TSnapshot>(
  config: TKnowledgeGraphCredentialProjection<TSnapshot>,
  credentialId: string,
  repair?: TKnowledgeGraphCredentialRepairScope
): Promise<number> => {
  for (let pass = 1; pass <= AUTHZED_MAX_RECONCILIATION_PASSES; pass++) {
    const settled = await prisma.$transaction(
      async (tx) => {
        const deadline =
          Date.now() +
          KNOWLEDGE_GRAPH_CREDENTIAL_PROJECTION_TIMEOUT_MS -
          KNOWLEDGE_GRAPH_CREDENTIAL_WRITE_MARGIN_MS;
        const snapshot = await config.readSnapshot(tx, credentialId);
        try {
          await writeSnapshot(config, credentialId, snapshot, deadline, repair);
        } catch (error) {
          if (!isKnowledgeGraphProjectionSchemaMissing(error)) throw error;
          logger.warn(
            { component: "authzed", projection: config.targetType },
            "AuthZed lacks graph credential relations; apply the release schema and source backfill"
          );
          return true;
        }
        return JSON.stringify(snapshot) === JSON.stringify(await config.readSnapshot(tx, credentialId));
      },
      { maxWait: 5_000, timeout: KNOWLEDGE_GRAPH_CREDENTIAL_PROJECTION_TIMEOUT_MS }
    );
    if (settled) return pass;
  }
  throw new AuthzedProjectionUnstableError();
};
