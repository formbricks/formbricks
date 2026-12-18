import type { Prisma } from "@formbricks/database/prisma";
import { whereAttributeKeysOfDirectory } from "@/lib/contacts/attribute-key-scope";

const ATTRIBUTE_KEY_CAP_LOCK_PREFIX = "contact-attribute-key-cap:";

/**
 * The directory's key lock alone: a transaction advisory lock per directory, re-entrant, held until the
 * transaction ends. What a writer reads of the directory's keys after taking it includes every key a
 * writer holding it before committed.
 */
export const lockDirectoryAttributeKeyCreation = async (
  tx: Prisma.TransactionClient,
  directoryId: string
): Promise<void> => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ATTRIBUTE_KEY_CAP_LOCK_PREFIX + directoryId}))`;
};

/**
 * How many attribute keys the directory has, counted for its key cap under the directory's key lock
 * (`lockDirectoryAttributeKeyCreation`), so writers that check the cap and then create keys run one after
 * the other, and each counts the keys the one before it committed. Without it two writers with room for
 * one key each count the same keys and both create one. The v3 key create and the capped bulk upsert
 * count through here, then create their keys in the same transaction.
 *
 * Lock order (set out at `lockUniqueValues`). A contents write locks the directory row (`FOR KEY SHARE`),
 * the workspace row (`FOR SHARE`, `lockWorkspaceDirectory`), then the per-value advisory locks
 * (`lockUniqueValues`), then any contact rows; this lock comes last, after all of them, and nothing that
 * holds it waits for any of those afterwards: the bulk upsert takes it after its value and contact
 * locks, the single key create holds no contact or value lock at all. A lock always taken last can't be
 * part of a wait cycle.
 */
export const countDirectoryAttributeKeysForCap = async (
  tx: Prisma.TransactionClient,
  directoryId: string
): Promise<number> => {
  await lockDirectoryAttributeKeyCreation(tx, directoryId);
  // Read committed takes a snapshot per statement: this count sees what the lock's last holder committed.
  return tx.contactAttributeKey.count({ where: whereAttributeKeysOfDirectory(directoryId) });
};
