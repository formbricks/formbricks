import "server-only";
import { createId } from "@paralleldrive/cuid2";
import type { Prisma } from "@formbricks/database/prisma";
import { getContactIdentityAttributeLengthIssue } from "@formbricks/types/contact-attribute";
import {
  whereAttributeKeysOfDirectory,
  whereDirectoryAttributeKey,
} from "@/lib/contacts/attribute-key-scope";
import type { TContactDirectoryMatchingKey } from "@/modules/ee/contacts/directories/types";
import {
  type TAttributeStorageColumns,
  omitUnchangedOverlongValues,
  prepareLenientAttributeColumns,
} from "@/modules/ee/contacts/lib/attribute-storage";
import {
  type TWorkspaceContactDirectory,
  withWorkspaceDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import type { TContactWithAttributeValues } from "@/modules/ee/contacts/lib/contact-identity";
import {
  formatValidationError,
  validateAndParseAttributeValue,
} from "@/modules/ee/contacts/lib/validate-attribute-type";
import { getUniqueValueKey } from "@/modules/ee/contacts/types/contact-api-requests";
import { upsertAttributesInBatches } from "./directory-contact-bulk-sql";

/**
 * Writing one contact of a contact directory by its attribute values: the rules the v2 management API's
 * create and the v3 contact create and update share (ENG-7746), so the matching and uniqueness rules
 * live once.
 *
 * - The directory's matching key (`email` or `userId`) is required and non-empty.
 * - `email` and `userId` are unique within the directory: a value another contact holds is refused,
 *   naming the attribute.
 * - Every key must exist in the directory; these writes never create keys.
 * - A value is stored in the columns of its key's data type.
 *
 * Each write runs in one transaction that holds the creating workspace's directory
 * (`withWorkspaceDirectory`), so it never lands in a directory the workspace has left, and the
 * uniqueness check runs inside it under a transaction-scoped advisory lock on each `(directory, key,
 * value)` it writes: two of these writes racing for the same email serialize, and the second sees the
 * first. A refusal is returned before anything is written. CSV locks its matching values per chunk. The SDK's
 * identify checks the same values without that lock.
 */

/** A value a caller writes: text, or a number for a `number` key. */
export type TDirectoryContactAttributeValue = string | number;

/**
 * How a value meets its key's data type. `strict`: it must already be of that type (a JS number for
 * `number`, an ISO 8601 string for `date`), as the SDK's identify requires; a value that isn't is
 * refused. `lenient`: it is converted where it can be and kept as text where it can't, as the CSV
 * import does; the v2 management API, whose values are all strings, writes this way.
 */
export type TDirectoryContactValueMode = "strict" | "lenient";

export type TDirectoryContactWriteRefusal =
  /** The matching key is missing or empty (create), or set to null or empty (update). */
  | { reason: "identity_required"; key: TContactDirectoryMatchingKey }
  | { reason: "identity_too_long"; key: TContactDirectoryMatchingKey; message: string }
  /** Another contact of the directory holds this `email` or `userId`. */
  | { reason: "value_taken"; key: TContactDirectoryMatchingKey }
  /** Keys the directory doesn't have, in request order. */
  | { reason: "unknown_keys"; keys: string[] }
  /** Values that don't meet their key's data type (strict mode only). */
  | { reason: "invalid_values"; issues: { key: string; message: string }[] }
  /** The contact isn't in the directory (update only). */
  | { reason: "contact_not_found" }
  /** The contact's `updatedAt` isn't the one the caller expected (update only). */
  | { reason: "stale"; currentUpdatedAt: Date };

export type TDirectoryContactWriteResult<T> =
  | { ok: true; data: T }
  | { ok: false; refusal: TDirectoryContactWriteRefusal };

type TTransaction = Prisma.TransactionClient;

/** Reads what the caller returns, in the write's transaction, so it is what the write committed. */
export type TReadContact<T> = (tx: TTransaction, contactId: string) => Promise<T>;

/** Total, locale-independent order, so concurrent writes take the same locks in the same order. */
const compareCodeUnits = (a: string, b: string): number => {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
};

const refuse = <T>(refusal: TDirectoryContactWriteRefusal): TDirectoryContactWriteResult<T> => ({
  ok: false,
  refusal,
});

/**
 * Holds, until the transaction ends, one advisory lock per unique value it writes. Taken in a fixed
 * order, so two writes over the same pair of values can't deadlock. The bulk upsert takes the same locks
 * (`directory-contact-bulk-upsert`), so it serializes with these writes on every value they share.
 *
 * Lock order. Every contact write of a directory takes its locks in this order, so no two of them can
 * wait on each other in a cycle:
 *
 * 1. the directory's row, then the workspace's row (`withWorkspaceDirectory`);
 * 2. these per-value advisory locks;
 * 3. contact rows (`FOR NO KEY UPDATE`, in id order when there are several): it serializes the
 *    contact's writers and waits for its delete (`FOR UPDATE`), but not for the `KEY SHARE` an insert
 *    referencing the contact takes (a display, a response, an SDK attribute), which `FOR UPDATE` would block;
 * 4. the directory's key-cap lock (`countDirectoryAttributeKeysForCap`), last, by a capped bulk upsert
 *    that creates keys.
 *
 * The values come from the request, so a write knows them before it locks any contact. Taking them
 * after a contact's row would let an update holding contact C wait for a value a bulk upsert holds,
 * while the bulk upsert waits for C's row: a deadlock Postgres breaks by aborting one of them.
 */
export const lockUniqueValues = async (
  tx: TTransaction,
  directoryId: string,
  values: readonly (readonly [TContactDirectoryMatchingKey, string])[]
): Promise<void> => {
  if (values.length === 0) return;
  const lockKeys = values
    .map(([key, value]) => `contact-unique-value:${directoryId}:${key}:${value}`)
    .sort(compareCodeUnits);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(key)) FROM unnest(${lockKeys}::text[]) AS key`;
};

/**
 * Locks, by id, the rows of the directory's contacts holding one of `identityValues` as their matching
 * key's value. Taken after the values' advisory locks (`lockUniqueValues`), never before.
 */
export const lockMatchedContacts = async (
  tx: TTransaction,
  directoryId: string,
  identityKey: string,
  identityValues: string[]
): Promise<void> => {
  await tx.$executeRaw`
    SELECT c."id" FROM "Contact" c
    WHERE c."directoryId" = ${directoryId}
      AND EXISTS (
        SELECT 1 FROM "ContactAttribute" a
        JOIN "ContactAttributeKey" k ON k."id" = a."attributeKeyId"
        WHERE a."contactId" = c."id" AND k."directoryId" = ${directoryId} AND k."key" = ${identityKey}
          AND a."value" = ANY(${identityValues}::text[])
      )
    ORDER BY c."id"
    FOR NO KEY UPDATE OF c`;
};

/** The first unique key among `values` that another contact of the directory holds, if any. */
const findTakenUniqueKey = async (
  tx: TTransaction,
  directoryId: string,
  values: readonly (readonly [TContactDirectoryMatchingKey, string])[],
  exceptContactId?: string
): Promise<TContactDirectoryMatchingKey | null> => {
  for (const [key, value] of values) {
    const holder = await tx.contact.findFirst({
      where: {
        directoryId,
        ...(exceptContactId === undefined ? {} : { id: { not: exceptContactId } }),
        attributes: { some: { attributeKey: whereDirectoryAttributeKey(directoryId, key), value } },
      },
      select: { id: true },
    });
    if (holder) return key;
  }
  return null;
};

type TResolvedValue = { key: string; attributeKeyId: string; columns: TAttributeStorageColumns };

/**
 * The directory's keys for `values`, with each value in its key's columns, or the refusal: unknown keys
 * first, then (strict mode) values of the wrong type.
 */
const resolveValues = async (
  tx: TTransaction,
  directoryId: string,
  values: Record<string, TDirectoryContactAttributeValue | null>,
  mode: TDirectoryContactValueMode
): Promise<
  | { ok: true; set: TResolvedValue[]; removeKeyIds: string[] }
  | { ok: false; refusal: TDirectoryContactWriteRefusal }
> => {
  const keys = Object.keys(values);
  const found =
    keys.length === 0
      ? []
      : await tx.contactAttributeKey.findMany({
          where: { ...whereAttributeKeysOfDirectory(directoryId), key: { in: keys } },
          select: { id: true, key: true, dataType: true },
        });
  const byKey = new Map(found.map((attributeKey) => [attributeKey.key, attributeKey]));

  const unknown = keys.filter((key) => !byKey.has(key));
  if (unknown.length > 0) return { ok: false, refusal: { reason: "unknown_keys", keys: unknown } };

  const set: TResolvedValue[] = [];
  const removeKeyIds: string[] = [];
  const issues: { key: string; message: string }[] = [];
  for (const [key, value] of Object.entries(values)) {
    const attributeKey = byKey.get(key);
    if (!attributeKey) continue;
    if (value === null) {
      removeKeyIds.push(attributeKey.id);
      continue;
    }
    if (mode === "lenient") {
      set.push({
        key,
        attributeKeyId: attributeKey.id,
        columns: prepareLenientAttributeColumns(value, attributeKey.dataType),
      });
      continue;
    }
    const validated = validateAndParseAttributeValue(value, attributeKey.dataType, key);
    if (validated.valid) set.push({ key, attributeKeyId: attributeKey.id, columns: validated.parsedValue });
    else issues.push({ key, message: formatValidationError(validated.error) });
  }
  if (issues.length > 0) return { ok: false, refusal: { reason: "invalid_values", issues } };

  // Row locks in attribute-key order (ENG-2252), as the SDK's identify takes them.
  set.sort((a, b) => compareCodeUnits(a.attributeKeyId, b.attributeKeyId));
  return { ok: true, set, removeKeyIds };
};

/**
 * The unique values among `values` that the write sets, as text: what the uniqueness check compares.
 * The matching key comes first, then the other unique key: the order v2 always reported them in.
 */
const uniqueValuesOf = (
  identityKey: TContactDirectoryMatchingKey,
  values: Record<string, TDirectoryContactAttributeValue | null>
): (readonly [TContactDirectoryMatchingKey, string])[] =>
  [identityKey, getUniqueValueKey(identityKey)].flatMap((key) => {
    const value = values[key];
    return value === undefined || value === null || value === "" ? [] : [[key, String(value)] as const];
  });

/**
 * Creates a contact of `directory` from `workspaceId` (which records where it was created) with
 * `attributes`. Refused, in this order, when the matching key is missing, when another contact holds the
 * matching key's value or the other unique key's, when a key isn't the directory's, or (strict) when a
 * value isn't of its key's type. Throws `ContactDirectoryMissingError` when `directory` is no longer the
 * workspace's.
 */
export const createDirectoryContact = async <T>({
  directory,
  workspaceId,
  attributes,
  mode,
  read,
}: {
  directory: TWorkspaceContactDirectory;
  workspaceId: string;
  attributes: Record<string, TDirectoryContactAttributeValue>;
  mode: TDirectoryContactValueMode;
  read: TReadContact<T>;
}): Promise<TDirectoryContactWriteResult<T>> => {
  const identityKey = directory.matchingKey;
  const identityValue = attributes[identityKey];
  if (identityValue === undefined || identityValue === "") {
    return refuse({ reason: "identity_required", key: identityKey });
  }

  const uniqueValues = uniqueValuesOf(identityKey, attributes);

  return withWorkspaceDirectory(
    workspaceId,
    async (tx) => {
      await lockUniqueValues(tx, directory.id, uniqueValues);
      const taken = await findTakenUniqueKey(tx, directory.id, uniqueValues);
      if (taken) return refuse<T>({ reason: "value_taken", key: taken });

      const resolved = await resolveValues(tx, directory.id, attributes, mode);
      if (!resolved.ok) return refuse<T>(resolved.refusal);

      const { id } = await tx.contact.create({
        data: {
          // The directory owns the contact; the workspace records where it was created.
          directoryId: directory.id,
          workspaceId,
          attributes: {
            createMany: {
              data: resolved.set.map(({ attributeKeyId, columns }) => ({ attributeKeyId, ...columns })),
            },
          },
        },
        select: { id: true },
      });
      return { ok: true as const, data: await read(tx, id) };
    },
    { expectedDirectoryId: directory.id }
  );
};

/**
 * Changes a contact of `directory`, through `workspaceId` (a workspace linked to it), as a merge over
 * `attributes`: a key with a value sets it, a key with `null` removes the contact's value. The contact's
 * row is locked for the transaction and its `updatedAt` moves, so `expectedUpdatedAt` (when given) is
 * compared against the value the last such change left. An empty `attributes` writes nothing. Returns
 * the contact as `read` sees it under the lock, before the change, and after it.
 *
 * Refused, in this order, when the contact isn't in the directory, when it changed since
 * `expectedUpdatedAt`, when a new or changed identity exceeds the length cap, when the matching key
 * would be removed, when another contact holds an `email` or `userId` being set, when a key isn't
 * the directory's, or when a value isn't of its key's type. Throws
 * `ContactDirectoryMissingError` when `directory` is no longer the workspace's.
 */
export const updateDirectoryContact = async <T extends TContactWithAttributeValues>({
  directory,
  workspaceId,
  contactId,
  attributes,
  expectedUpdatedAt,
  read,
}: {
  directory: TWorkspaceContactDirectory;
  workspaceId: string;
  contactId: string;
  attributes: Record<string, TDirectoryContactAttributeValue | null>;
  expectedUpdatedAt?: Date;
  read: TReadContact<T>;
}): Promise<TDirectoryContactWriteResult<{ before: T; after: T }>> =>
  withWorkspaceDirectory(
    workspaceId,
    async (tx) => {
      const identityKey = directory.matchingKey;
      const uniqueValues = uniqueValuesOf(identityKey, attributes);
      // Before the contact's row: the lock order `lockUniqueValues` sets out.
      await lockUniqueValues(tx, directory.id, uniqueValues);

      const [locked] = await tx.$queryRaw<{ updatedAt: Date }[]>`
        SELECT "updated_at" AS "updatedAt" FROM "Contact"
        WHERE "id" = ${contactId} AND "directoryId" = ${directory.id}
        FOR NO KEY UPDATE`;
      if (!locked) return refuse<{ before: T; after: T }>({ reason: "contact_not_found" });
      if (expectedUpdatedAt && locked.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
        return refuse<{ before: T; after: T }>({ reason: "stale", currentUpdatedAt: locked.updatedAt });
      }
      // Read under the lock, so `before` is exactly what this change replaced.
      const before = await read(tx, contactId);
      // Compare full values under the lock before uniqueness checks or storage can truncate them.
      const changes = { ...attributes };
      omitUnchangedOverlongValues(changes, before.attributes);
      const changedUniqueValues = uniqueValuesOf(identityKey, changes);
      for (const [key, value] of changedUniqueValues) {
        const message = getContactIdentityAttributeLengthIssue(key, value);
        if (message) return refuse<{ before: T; after: T }>({ reason: "identity_too_long", key, message });
      }
      if (Object.keys(changes).length === 0) return { ok: true as const, data: { before, after: before } };

      const identityValue = changes[identityKey];
      if (identityValue === null || identityValue === "") {
        return refuse<{ before: T; after: T }>({ reason: "identity_required", key: identityKey });
      }

      const taken = await findTakenUniqueKey(tx, directory.id, changedUniqueValues, contactId);
      if (taken) return refuse<{ before: T; after: T }>({ reason: "value_taken", key: taken });

      const resolved = await resolveValues(tx, directory.id, changes, "strict");
      if (!resolved.ok) return refuse<{ before: T; after: T }>(resolved.refusal);

      if (resolved.removeKeyIds.length > 0) {
        await tx.contactAttribute.deleteMany({
          where: { contactId, attributeKeyId: { in: resolved.removeKeyIds } },
        });
      }
      const now = new Date();
      if (resolved.set.length > 0) {
        // One statement for every value: a new row takes these ids and timestamps, an existing one keeps
        // its id and `createdAt` and takes the new columns and `updatedAt`, as a per-row upsert would.
        await upsertAttributesInBatches(
          tx,
          resolved.set.map(({ attributeKeyId, columns }) => ({
            id: createId(),
            contactId,
            attributeKeyId,
            ...columns,
            createdAt: now,
            updatedAt: now,
          }))
        );
      }
      await tx.contact.update({
        where: { id: contactId },
        data: { updatedAt: now },
        select: { id: true },
      });
      return { ok: true as const, data: { before, after: await read(tx, contactId) } };
    },
    { expectedDirectoryId: directory.id }
  );
