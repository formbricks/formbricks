import { createId } from "@paralleldrive/cuid2";
import { setTimeout } from "node:timers/promises";
import { prisma } from "@formbricks/database";
import { getPostgresTimeoutReason, isTransactionConflictError } from "@formbricks/database/errors";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { ContactDirectoryMissingError, lockWorkspaceDirectory } from "./contact-directory";
import { upsertAttributesInBatches } from "./directory-contact-bulk-sql";
import { type TStoredContactAttribute, hasSameAttributeValue } from "./stored-attributes";

// Budget 8s for a lock on the first attempt and 12s on retry. These are per-lock limits;
// pool acquisition and other statements take additional time.
const IDENTIFY_ATTEMPT_LIMITS = { lock: "8s", statement: "10s" };
const IDENTIFY_RETRY_LIMITS = { lock: "12s", statement: "14s" };
const IDENTIFY_RETRY_START_BUDGET_MS = 12_000;

export type TAttributeWrite = Pick<TStoredContactAttribute, "key" | "attributeKeyId" | "dataType"> & {
  columns: Pick<TStoredContactAttribute, "value" | "valueNumber" | "valueDate">;
};

type TLockedAttribute = Pick<TStoredContactAttribute, "id" | "attributeKeyId" | "updatedAt"> &
  TAttributeWrite["columns"];

export class IdentifyAttributeWriteConflictError extends Error {
  constructor(options?: ErrorOptions) {
    super("Contact data is busy or changed during the identify update.", options);
    this.name = "IdentifyAttributeWriteConflictError";
  }
}

/** Why Postgres rolled the transaction back, when that makes it safe to run again. */
const getRollbackReason = (error: unknown) =>
  isTransactionConflictError(error) ? "transaction_conflict" : getPostgresTimeoutReason(error);

/**
 * What the caller gets once there is no retry left. Any wait on another writer (identity, key, value row or
 * directory) is a conflict. A statement timeout stays an error: it can also mean the database is slow.
 */
const toFinalError = (error: unknown): unknown => {
  const reason = getRollbackReason(error);
  return reason === "lock_timeout" || reason === "transaction_conflict"
    ? new IdentifyAttributeWriteConflictError({ cause: error })
    : error;
};

/** One retry across both identify transactions. Backoff starts after the failed transaction ends. */
export const createIdentifyAttributeWriter = ({
  contactId,
  userId,
  workspaceId,
  directoryId,
  storedAttributes,
}: {
  contactId: string;
  userId: string;
  workspaceId: string;
  directoryId: string;
  storedAttributes: TStoredContactAttribute[] | undefined;
}) => {
  if (!storedAttributes) return undefined;

  const startedAt = performance.now();
  const storedByKeyId = new Map(storedAttributes.map((attribute) => [attribute.attributeKeyId, attribute]));
  let retryUsed = false;

  const upsert = async (
    tx: Prisma.TransactionClient,
    attributes: TAttributeWrite[],
    retrying: boolean
  ): Promise<void> => {
    if (attributes.length === 0) return;

    const attributeKeyIds = attributes.map(({ attributeKeyId }) => attributeKeyId);
    const checkDefinitions = async (lock: Prisma.Sql) => {
      const keys = await tx.$queryRaw<Pick<TStoredContactAttribute, "id" | "key" | "dataType">[]>`
        SELECT "id", "key", "dataType" FROM "ContactAttributeKey"
        WHERE "directoryId" = ${directoryId} AND "id" = ANY(${attributeKeyIds}::text[])
        ${lock}
      `;
      const keysById = new Map(keys.map((key) => [key.id, key]));
      for (const attribute of attributes) {
        const key = keysById.get(attribute.attributeKeyId);
        if (key?.key !== attribute.key || key.dataType !== attribute.dataType) {
          throw new IdentifyAttributeWriteConflictError();
        }
      }
    };

    // Keep the definitions in place while waiting on value locks. KEY SHARE still allows
    // display-name and type edits, so check again with SHARE just before committing.
    await checkDefinitions(Prisma.sql`FOR KEY SHARE NOWAIT`);

    let verifiedExistingIds: string[] | undefined;
    if (retrying) {
      // In Read Committed the new-key path can still converge with a concurrent key creator. Lock
      // existing values, then let the upsert refuse any row inserted after this check.
      const current = await tx.$queryRaw<TLockedAttribute[]>`
        SELECT "id", "attributeKeyId", "updated_at" AS "updatedAt", "value", "valueNumber", "valueDate"
        FROM "ContactAttribute"
        WHERE "contactId" = ${contactId}
          AND "attributeKeyId" = ANY(${attributeKeyIds}::text[])
        ORDER BY "attributeKeyId" COLLATE "C"
        FOR UPDATE
      `;
      const currentByKeyId = new Map(current.map((attribute) => [attribute.attributeKeyId, attribute]));
      for (const { attributeKeyId } of attributes) {
        const before = storedByKeyId.get(attributeKeyId);
        const now = currentByKeyId.get(attributeKeyId);
        if (
          before?.id !== now?.id ||
          before?.updatedAt.getTime() !== now?.updatedAt.getTime() ||
          (now && !hasSameAttributeValue(before, now))
        ) {
          throw new IdentifyAttributeWriteConflictError();
        }
      }
      verifiedExistingIds = current.map(({ id }) => id);
    }

    const now = new Date();
    const rows = attributes.map(({ attributeKeyId, columns }) => ({
      id: createId(),
      contactId,
      attributeKeyId,
      ...columns,
      createdAt: now,
      updatedAt: now,
    }));
    if (verifiedExistingIds) {
      const written = await upsertAttributesInBatches(tx, rows, verifiedExistingIds);
      if (written !== rows.length) throw new IdentifyAttributeWriteConflictError();
    } else {
      await upsertAttributesInBatches(tx, rows);
    }

    // A definition editor could already hold the definition and be waiting on our value locks.
    // Roll back and use the bounded retry when upgrading the lock would block.
    await checkDefinitions(Prisma.sql`FOR SHARE NOWAIT`);
  };

  const run = async <T>(
    operation: string,
    write: (tx: Prisma.TransactionClient, retrying: boolean) => Promise<T>,
    canRetry?: (error: unknown) => boolean
  ): Promise<T> => {
    const attempt = (retrying: boolean) => {
      const limits = retrying ? IDENTIFY_RETRY_LIMITS : IDENTIFY_ATTEMPT_LIMITS;
      return prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`
          SELECT set_config('lock_timeout', ${limits.lock}, true),
                 set_config('statement_timeout', ${limits.statement}, true)
        `;
          // Recheck the public identity, not just the internal contact ID: an admin may have
          // changed or removed the userId while the original request waited or was rolling back.
          // Fail fast when an identity change is in flight so the SDK need not time out waiting for it.
          // Lock the identity value against reassignment. KEY SHARE on the contact and definition
          // still allows management to edit unrelated attributes and display names.
          const [identity] = await tx.$queryRaw<{ id: string }[]>`
            SELECT contact."id" FROM "Contact" AS contact
            JOIN "ContactAttribute" AS identity ON identity."contactId" = contact."id"
            JOIN "ContactAttributeKey" AS identity_key ON identity_key."id" = identity."attributeKeyId"
            WHERE contact."id" = ${contactId} AND contact."directoryId" = ${directoryId}
              AND identity_key."directoryId" = ${directoryId} AND identity_key."key" = 'userId'
              AND identity."value" = ${userId}
            FOR SHARE OF identity NOWAIT
            FOR KEY SHARE OF contact, identity_key NOWAIT
          `;
          if (!identity) throw new IdentifyAttributeWriteConflictError();
          const result = await write(tx, retrying);
          // Check membership before committing, after any wait on contact values. A directory save
          // can detach this workspace during that wait; a busy or changed membership rolls back the batch.
          const directory = await lockWorkspaceDirectory(tx, workspaceId, directoryId, { nowait: true });
          if (!directory) throw new ContactDirectoryMissingError();
          return result;
        },
        retrying ? { isolationLevel: "ReadCommitted" } : undefined
      );
    };

    try {
      return await attempt(false);
    } catch (error) {
      const retryReason =
        getRollbackReason(error) ?? (canRetry?.(error) ? "attribute_key_vanished" : undefined);
      const backoffMs = 25 + Math.random() * 50;
      if (
        !retryReason ||
        retryUsed ||
        performance.now() - startedAt + backoffMs >= IDENTIFY_RETRY_START_BUDGET_MS
      ) {
        throw toFinalError(error);
      }
      retryUsed = true;
      const context = { operation, contactId, workspaceId, reason: retryReason };
      logger.warn(context, "Retrying identify attribute transaction");
      await setTimeout(backoffMs);
      if (performance.now() - startedAt >= IDENTIFY_RETRY_START_BUDGET_MS) throw toFinalError(error);
      const result = await attempt(true).catch((retryError: unknown) => {
        throw toFinalError(retryError);
      });
      logger.info(context, "Recovered identify attribute transaction");
      return result;
    }
  };

  return { run, upsert };
};

export type TIdentifyAttributeWriter = NonNullable<ReturnType<typeof createIdentifyAttributeWriter>>;
