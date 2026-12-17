import { createId } from "@paralleldrive/cuid2";
import { setTimeout } from "node:timers/promises";
import { prisma } from "@formbricks/database";
import { getPostgresTimeoutReason, isTransactionConflictError } from "@formbricks/database/errors";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { ContactDirectoryMissingError, lockWorkspaceDirectory } from "./contact-directory";
import { upsertAttributesInBatches } from "./directory-contact-bulk-sql";
import { type TStoredContactAttribute, hasSameAttributeValue } from "./stored-attributes";

// Budget 8s for a lock on the first attempt and 12s on retry. These are per-lock limits;
// pool acquisition and other statements take additional time.
const IDENTIFY_ATTEMPT_LIMITS = { lock: "8s", statement: "10s" };
const IDENTIFY_RETRY_LIMITS = { lock: "12s", statement: "14s" };
const IDENTIFY_RETRY_START_BUDGET_MS = 12_000;

type TAttributeWrite = {
  attributeKeyId: string;
  columns: Pick<TStoredContactAttribute, "value" | "valueNumber" | "valueDate">;
};

type TLockedAttribute = Pick<TStoredContactAttribute, "id" | "attributeKeyId" | "updatedAt"> &
  TAttributeWrite["columns"];

export class IdentifyAttributeWriteConflictError extends Error {
  constructor() {
    super("Contact attributes changed before the identify update could be retried.");
    this.name = "IdentifyAttributeWriteConflictError";
  }
}

/** One retry across both identify transactions. Backoff starts after the failed transaction ends. */
export const createIdentifyAttributeWriter = ({
  contactId,
  workspaceId,
  directoryId,
  storedAttributes,
}: {
  contactId: string;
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

    let verifiedExistingIds: string[] | undefined;
    if (retrying) {
      // In Read Committed the new-key path can still converge with a concurrent key creator. Lock
      // existing values, then let the upsert refuse any row inserted after this check.
      const current = await tx.$queryRaw<TLockedAttribute[]>`
        SELECT "id", "attributeKeyId", "updated_at" AS "updatedAt", "value", "valueNumber", "valueDate"
        FROM "ContactAttribute"
        WHERE "contactId" = ${contactId}
          AND "attributeKeyId" = ANY(${attributes.map(({ attributeKeyId }) => attributeKeyId)}::text[])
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
    if (!verifiedExistingIds) {
      await upsertAttributesInBatches(tx, rows);
      return;
    }
    const written = await upsertAttributesInBatches(tx, rows, verifiedExistingIds);
    if (written !== rows.length) throw new IdentifyAttributeWriteConflictError();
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
          if (!(await lockWorkspaceDirectory(tx, workspaceId, directoryId))) {
            throw new ContactDirectoryMissingError();
          }
          const [contact] = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "Contact"
          WHERE "id" = ${contactId} AND "directoryId" = ${directoryId}
          FOR SHARE
        `;
          if (!contact) throw new ResourceNotFoundError("contact", contactId);
          return write(tx, retrying);
        },
        retrying ? { isolationLevel: "ReadCommitted" } : undefined
      );
    };

    try {
      return await attempt(false);
    } catch (error) {
      const reason = isTransactionConflictError(error)
        ? "transaction_conflict"
        : getPostgresTimeoutReason(error);
      const retryReason = reason ?? (canRetry?.(error) ? "attribute_key_vanished" : undefined);
      const backoffMs = 25 + Math.random() * 50;
      if (
        !retryReason ||
        retryUsed ||
        performance.now() - startedAt + backoffMs >= IDENTIFY_RETRY_START_BUDGET_MS
      ) {
        throw error;
      }
      retryUsed = true;
      const context = { operation, contactId, workspaceId, reason: retryReason };
      logger.warn(context, "Retrying identify attribute transaction");
      await setTimeout(backoffMs);
      if (performance.now() - startedAt >= IDENTIFY_RETRY_START_BUDGET_MS) throw error;
      const result = await attempt(true);
      logger.info(context, "Recovered identify attribute transaction");
      return result;
    }
  };

  return { run, upsert };
};

export type TIdentifyAttributeWriter = NonNullable<ReturnType<typeof createIdentifyAttributeWriter>>;
