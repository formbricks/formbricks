import "server-only";
import { createId } from "@paralleldrive/cuid2";
import type { Prisma } from "@formbricks/database/prisma";
import type { TContactAttributeDataType } from "@formbricks/types/contact-attribute-key";
import type { TContactDirectoryMatchingKey } from "@/modules/ee/contacts/directories/types";
import { countDirectoryAttributeKeysForCap } from "@/modules/ee/contacts/lib/attribute-key-cap";
import {
  whereAttributeKeysOfDirectory,
  whereDirectoryAttributeKey,
} from "@/modules/ee/contacts/lib/attribute-key-scope";
import { prepareAttributeColumnsForStorage } from "@/modules/ee/contacts/lib/attribute-storage";
import {
  type TWorkspaceContactDirectory,
  withWorkspaceDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import {
  CONTACTS_OLDEST_FIRST,
  groupContactsByIdentity,
  pickContactForRow,
} from "@/modules/ee/contacts/lib/contact-identity";
import { lockUniqueValues } from "@/modules/ee/contacts/lib/directory-contact-writes";
import { getUniqueValueKey } from "@/modules/ee/contacts/types/contact";
import {
  collectValuesByKey,
  newKeysRefusal,
  resolveAttributeTypes,
} from "./directory-contact-bulk-key-checks";
import {
  type TAttributeKeyUpsert,
  type TAttributeUpsertData,
  upsertAttributeKeysInBatches,
  upsertAttributesInBatches,
} from "./directory-contact-bulk-sql";

/**
 * Creating or updating many contacts of a contact directory in one transaction: the rules the v2
 * management API's bulk upload and the v3 bulk upsert share (ENG-7746), so the matching and uniqueness
 * rules live once.
 *
 * - Every row needs a non-empty value for the directory's matching key, and no two rows may share a
 *   value of the matching key or of the other unique key (`email`/`userId`). The caller refuses such a
 *   batch before calling (`findBulkContactRowsRefusal`, which the v3 operation runs; the v2 route's
 *   schema holds the same rules), since the rules are about the request alone.
 * - A row matches the contacts holding its matching key's value: the one with the row's `userId`, else
 *   the oldest (`pickContactForRow`). A matched row sets the values it names that differ; an unmatched
 *   row creates a contact.
 * - A row that would take the other unique key's value another contact holds fails alone and writes
 *   nothing; the other rows still apply.
 * - Keys the directory lacks are created (named as given, else after the key) with a data type detected
 *   from the batch's values; a new key that isn't a safe identifier or is reserved, a value an existing
 *   `number`/`date` key can't store, and (when `maxAttributeKeys` is given) a batch that would take the
 *   directory past that many keys refuse the whole batch before anything is written.
 *
 * Locks, in the order the single-contact writes take them, so a bulk upsert can't deadlock with them:
 * the creating workspace's directory (`withWorkspaceDirectory`), then the rows of the contacts the batch
 * matches (`FOR UPDATE`, by id, as an update locks its contact), then the advisory lock of every unique
 * value the batch holds (`lockUniqueValues`, as a create or an update takes them). The matched rows are
 * locked once more after the advisory locks, for a contact created by a write that held them. A capped
 * batch that creates keys then takes the directory's key lock, last, and re-reads its new keys under it
 * (`settleNewKeysUnderLock`). Whatever lock another writer takes, a key it created meanwhile keeps its type
 * and name: the key INSERT returns the stored types and checks them (`typesAsStored`). Every read
 * the decision depends on runs after those locks, in the same transaction: a constant number of queries,
 * whatever the batch size.
 */

/** One row: its attribute values, as text. `name` names a key the row creates (and renames one, v2). */
export type TBulkContactRow = {
  attributes: { attributeKey: { key: string; name?: string }; value: string }[];
};

export type TBulkContactRowOutcome =
  | { status: "created"; contactId: string }
  | { status: "updated"; contactId: string }
  /** Another contact of the directory holds the row's value of `key`. */
  | { status: "failed"; reason: "value_taken"; key: TContactDirectoryMatchingKey };

export type TBulkContactValueIssue = {
  key: string;
  dataType: TContactAttributeDataType;
  values: { index: number; value: string }[];
};

/** What the rows alone refuse, with no data read. */
export type TBulkContactRowsRefusal =
  /** Rows without a value for the matching key. */
  | { reason: "identity_required"; key: TContactDirectoryMatchingKey; indices: number[] }
  /** Rows repeating a value of `key` an earlier row holds (every row after the first). */
  | { reason: "duplicate_values"; key: TContactDirectoryMatchingKey; indices: number[] };

/** What the directory's state refuses: the whole batch, before anything is written. */
export type TBulkContactRefusal =
  /** New keys that aren't safe identifiers. */
  | { reason: "invalid_new_keys"; keys: string[] }
  /** New keys reserved for future default attributes. */
  | { reason: "reserved_keys"; keys: string[] }
  /** The new keys would take the directory past `max` keys. */
  | { reason: "too_many_keys"; newKeys: number; max: number }
  /** Values an existing typed key can't store. */
  | { reason: "invalid_values"; issues: TBulkContactValueIssue[] };

export type TBulkContactUpsertResult =
  | { ok: true; rows: TBulkContactRowOutcome[] }
  | { ok: false; refusal: TBulkContactRefusal };

type TTransaction = Prisma.TransactionClient;
type TExistingKey = { id: string; key: string; name: string | null; dataType: TContactAttributeDataType };
type TExistingAttribute = { id: string; attributeKey: { key: string }; createdAt: Date; value: string };
type TExistingContact = { id: string; attributes: TExistingAttribute[] };

type TRowAttribute = TBulkContactRow["attributes"][number];
type TRowValueChange = { attribute: TRowAttribute; existing?: TExistingAttribute };

/** Total, locale-independent order, so concurrent writes lock rows in the same order. */
const compareCodeUnits = (a: string, b: string): number => {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
};

const valueOf = (row: TBulkContactRow, key: string): string | undefined =>
  row.attributes.find((attr) => attr.attributeKey.key === key)?.value;

const refuse = (refusal: TBulkContactRefusal): TBulkContactUpsertResult => ({ ok: false, refusal });

/** Rows after the first holding the same non-empty value of `key`. */
const repeatedValueIndices = (rows: TBulkContactRow[], key: string): number[] => {
  const seen = new Set<string>();
  const repeated: number[] = [];
  rows.forEach((row, index) => {
    const value = valueOf(row, key);
    if (!value) return;
    if (seen.has(value)) repeated.push(index);
    else seen.add(value);
  });
  return repeated;
};

/**
 * What the rows alone refuse, before any lock or read: a missing matching key, then a value of the
 * matching key or the other unique key repeated across rows.
 */
export const findBulkContactRowsRefusal = (
  rows: TBulkContactRow[],
  identityKey: TContactDirectoryMatchingKey
): TBulkContactRowsRefusal | null => {
  const missing = rows.flatMap((row, index) => (valueOf(row, identityKey) ? [] : [index]));
  if (missing.length > 0) return { reason: "identity_required", key: identityKey, indices: missing };

  for (const key of [identityKey, getUniqueValueKey(identityKey)]) {
    const indices = repeatedValueIndices(rows, key);
    if (indices.length > 0) return { reason: "duplicate_values", key, indices };
  }
  return null;
};

/**
 * Locks, by id, the rows of the directory's contacts holding one of `identityValues` as their matching
 * key's value. Re-locking a row the transaction holds is a no-op.
 */
const lockMatchedContacts = async (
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
    FOR UPDATE OF c`;
};

/** The values a matched row sets: the ones that differ from the contact's. */
const changesOf = (row: TBulkContactRow, contact: TExistingContact): TRowValueChange[] => {
  const existingByKey = new Map(contact.attributes.map((attr) => [attr.attributeKey.key, attr]));
  return row.attributes.flatMap((attribute) => {
    const existing = existingByKey.get(attribute.attributeKey.key);
    return existing?.value === attribute.value ? [] : [{ attribute, existing }];
  });
};

type TPlan = {
  outcomes: TBulkContactRowOutcome[];
  /** The rows that don't fail: the ones whose keys are created (or, with a name, renamed). */
  applied: TBulkContactRow[];
  creates: { contactId: string; row: TBulkContactRow }[];
  updates: { contactId: string; changes: TRowValueChange[] }[];
};

/** What each row does, against the contacts and taken values read under the locks. */
const planRows = (
  rows: TBulkContactRow[],
  identityKey: TContactDirectoryMatchingKey,
  matches: Map<string, TExistingContact[]>,
  takenOtherValues: Set<string>
): TPlan => {
  const otherKey = getUniqueValueKey(identityKey);
  const takes = (attributes: { attributeKey: { key: string }; value: string }[]) =>
    attributes.some((attr) => attr.attributeKey.key === otherKey && takenOtherValues.has(attr.value));
  const plan: TPlan = { outcomes: [], applied: [], creates: [], updates: [] };

  for (const row of rows) {
    const identityValue = valueOf(row, identityKey) ?? "";
    const contact = pickContactForRow(matches.get(identityValue) ?? [], valueOf(row, "userId"));
    const changes = contact ? changesOf(row, contact) : [];
    if (takes(contact ? changes.map(({ attribute }) => attribute) : row.attributes)) {
      plan.outcomes.push({ status: "failed", reason: "value_taken", key: otherKey });
      continue;
    }
    plan.applied.push(row);
    if (contact) {
      if (changes.length > 0) plan.updates.push({ contactId: contact.id, changes });
      plan.outcomes.push({ status: "updated", contactId: contact.id });
    } else {
      const contactId = createId();
      plan.creates.push({ contactId, row });
      plan.outcomes.push({ status: "created", contactId });
    }
  }
  return plan;
};

/** Keys the written rows create, and existing keys a row renames (v2 sends a name with every value). */
const keysToUpsert = (
  plan: TPlan,
  existingByKey: Map<string, TExistingKey>,
  types: Map<string, TContactAttributeDataType>
): Map<string, TAttributeKeyUpsert> => {
  const upserts = new Map<string, TAttributeKeyUpsert>();
  for (const { attributeKey } of plan.applied.flatMap((row) => row.attributes)) {
    const existing = existingByKey.get(attributeKey.key);
    if (!existing) {
      upserts.set(attributeKey.key, {
        key: attributeKey.key,
        name: attributeKey.name ?? attributeKey.key,
        dataType: types.get(attributeKey.key) ?? "string",
        // Created with that name; if another writer created it meanwhile, renamed only to a sent name.
        rename: attributeKey.name !== undefined,
      });
    } else if (attributeKey.name !== undefined && existing.name !== attributeKey.name) {
      upserts.set(attributeKey.key, {
        key: attributeKey.key,
        name: attributeKey.name,
        dataType: existing.dataType,
        rename: true,
      });
    }
  }
  return upserts;
};

type TKeyUpserts = ReturnType<typeof keysToUpsert>;

/** A key the batch planned as new exists with a type that can't store some of its values. */
class BulkAttributeKeyTypeClashError extends Error {
  constructor(readonly issues: TBulkContactValueIssue[]) {
    super("A contact attribute key created during the bulk upsert can't store its values");
    this.name = "BulkAttributeKeyTypeClashError";
  }
}

/**
 * The types the batch writes its values with, after its key upsert. A writer outside the directory's key
 * lock can create a key between the locked re-read and the INSERT, which then keeps that key's own type;
 * the types the INSERT returns are checked against the plan with no extra read. A key whose stored type
 * differs is treated as an existing key: the batch's values take its type, and a value it can't store
 * throws {@link BulkAttributeKeyTypeClashError}, rolling the batch back.
 */
const typesAsStored = (
  planned: Map<string, TContactAttributeDataType>,
  upserts: TKeyUpserts,
  storedTypes: Map<string, TContactAttributeDataType>,
  valuesByKey: ReturnType<typeof collectValuesByKey>,
  existingByKey: Map<string, TExistingKey>
): Map<string, TContactAttributeDataType> => {
  const changed = [...upserts.values()].filter(({ key, dataType }) => {
    const stored = storedTypes.get(key);
    return stored !== undefined && stored !== dataType;
  });
  if (changed.length === 0) return planned;

  const asStored = new Map<string, { dataType: TContactAttributeDataType }>(existingByKey);
  for (const { key } of changed) asStored.set(key, { dataType: storedTypes.get(key) ?? "string" });
  const { types, issues } = resolveAttributeTypes(valuesByKey, asStored);
  if (issues.length > 0) throw new BulkAttributeKeyTypeClashError(issues);
  return types;
};

/**
 * For a capped batch that creates keys: counts the directory's keys under its key lock
 * (`countDirectoryAttributeKeysForCap`), last of the batch's locks, after the contact rows and the
 * per-value locks, and re-reads the new keys under it. A writer that held the lock before this one may
 * have created some of them since `readState`: they are existing keys now (added to `existingByKey`), so
 * they don't count against the cap, keep their own type and name, and a value of the batch their type
 * can't store refuses it as for any existing key. An uncapped batch takes no lock (v2 batches don't
 * serialize on the directory): its key INSERT checks a key created meanwhile instead (`typesAsStored`).
 * Returns the refusal, or the types and key upserts to write.
 */
const settleNewKeysUnderLock = async (
  tx: TTransaction,
  directoryId: string,
  {
    plan,
    valuesByKey,
    existingByKey,
    types,
    upserts,
    maxAttributeKeys,
  }: {
    plan: TPlan;
    valuesByKey: ReturnType<typeof collectValuesByKey>;
    existingByKey: Map<string, TExistingKey>;
    types: Map<string, TContactAttributeDataType>;
    upserts: TKeyUpserts;
    maxAttributeKeys: number | undefined;
  }
): Promise<TBulkContactRefusal | { types: Map<string, TContactAttributeDataType>; upserts: TKeyUpserts }> => {
  const plannedNewKeys = [...upserts.keys()].filter((key) => !existingByKey.has(key));
  if (plannedNewKeys.length === 0 || maxAttributeKeys === undefined) return { types, upserts };

  const current = await countDirectoryAttributeKeysForCap(tx, directoryId);
  const createdMeanwhile = await tx.contactAttributeKey.findMany({
    where: { ...whereAttributeKeysOfDirectory(directoryId), key: { in: plannedNewKeys } },
    select: { id: true, key: true, name: true, dataType: true },
  });
  let settled = { types, upserts };
  if (createdMeanwhile.length > 0) {
    for (const key of createdMeanwhile) existingByKey.set(key.key, key);
    const resolved = resolveAttributeTypes(valuesByKey, existingByKey);
    if (resolved.issues.length > 0) return { reason: "invalid_values", issues: resolved.issues };
    settled = { types: resolved.types, upserts: keysToUpsert(plan, existingByKey, resolved.types) };
  }

  const newKeys = [...settled.upserts.keys()].filter((key) => !existingByKey.has(key)).length;
  if (current + newKeys > maxAttributeKeys)
    return { reason: "too_many_keys", newKeys, max: maxAttributeKeys };
  return settled;
};

/** The attribute rows the plan writes, ordered by contact then key, the order identify locks them in. */
const attributeRowsOf = (
  plan: TPlan,
  attributeKeyIds: Map<string, string>,
  types: Map<string, TContactAttributeDataType>
): TAttributeUpsertData[] => {
  const now = new Date();
  const toRow = (
    contactId: string,
    { attributeKey, value }: TRowAttribute,
    existing?: TExistingAttribute
  ): TAttributeUpsertData => {
    const columns = prepareAttributeColumnsForStorage(value, types.get(attributeKey.key) ?? "string");
    return {
      id: existing?.id ?? createId(),
      contactId,
      attributeKeyId: attributeKeyIds.get(attributeKey.key) ?? "",
      value: columns.value,
      valueNumber: columns.valueNumber,
      valueDate: columns.valueDate,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
  };
  return [
    ...plan.creates.flatMap(({ contactId, row }) => row.attributes.map((attr) => toRow(contactId, attr))),
    ...plan.updates.flatMap(({ contactId, changes }) =>
      changes.map(({ attribute, existing }) => toRow(contactId, attribute, existing))
    ),
  ].sort(
    (a, b) =>
      compareCodeUnits(a.contactId, b.contactId) || compareCodeUnits(a.attributeKeyId, b.attributeKeyId)
  );
};

/** Reads, under the locks, what the decision depends on. */
const readState = async (
  tx: TTransaction,
  directoryId: string,
  identityKey: TContactDirectoryMatchingKey,
  rows: TBulkContactRow[]
) => {
  const otherKey = getUniqueValueKey(identityKey);
  const identityValues = rows.map((row) => valueOf(row, identityKey) ?? "");
  const otherValues = rows.flatMap((row) => {
    const value = valueOf(row, otherKey);
    return value === undefined ? [] : [value];
  });
  const keys = Array.from(
    new Set(rows.flatMap((row) => row.attributes.map((attr) => attr.attributeKey.key)))
  );

  const [taken, contacts, existingKeys] = await Promise.all([
    tx.contactAttribute.findMany({
      where: { attributeKey: whereDirectoryAttributeKey(directoryId, otherKey), value: { in: otherValues } },
      select: { value: true },
    }),
    tx.contact.findMany({
      where: {
        directoryId,
        attributes: {
          some: {
            attributeKey: whereDirectoryAttributeKey(directoryId, identityKey),
            value: { in: identityValues },
          },
        },
      },
      select: {
        attributes: {
          select: { attributeKey: { select: { key: true } }, createdAt: true, id: true, value: true },
        },
        id: true,
      },
      orderBy: CONTACTS_OLDEST_FIRST,
    }),
    tx.contactAttributeKey.findMany({
      where: { ...whereAttributeKeysOfDirectory(directoryId), key: { in: keys } },
    }),
  ]);

  return {
    takenOtherValues: new Set(taken.map(({ value }) => value)),
    matches: groupContactsByIdentity(contacts, identityKey),
    existingByKey: new Map(existingKeys.map((key) => [key.key, key as TExistingKey])),
  };
};

/**
 * Creates or updates `rows` as contacts of `directory`, from `workspaceId` (a workspace linked to it,
 * which records where a new contact or key was created). Returns each row's outcome in request order, or
 * the refusal of the whole batch, in which case nothing was written. Throws
 * `ContactDirectoryMissingError` when `directory` is no longer the workspace's.
 */
export const upsertDirectoryContactsBulk = async ({
  directory,
  workspaceId,
  rows,
  maxAttributeKeys,
}: {
  directory: TWorkspaceContactDirectory;
  workspaceId: string;
  rows: TBulkContactRow[];
  /** The most keys the directory may hold after the batch; unchecked when absent. */
  maxAttributeKeys?: number;
}): Promise<TBulkContactUpsertResult> => {
  const identityKey = directory.matchingKey;
  const identityValues = rows.map((row) => valueOf(row, identityKey) ?? "");
  const otherKey = getUniqueValueKey(identityKey);
  const uniqueValues = rows.flatMap((row) => {
    const other = valueOf(row, otherKey);
    return [
      [identityKey, valueOf(row, identityKey) ?? ""] as const,
      ...(other ? [[otherKey, other] as const] : []),
    ];
  });

  return withWorkspaceDirectory(
    workspaceId,
    async (tx): Promise<TBulkContactUpsertResult> => {
      await lockMatchedContacts(tx, directory.id, identityKey, identityValues);
      await lockUniqueValues(tx, directory.id, uniqueValues);
      await lockMatchedContacts(tx, directory.id, identityKey, identityValues);

      const { takenOtherValues, matches, existingByKey } = await readState(
        tx,
        directory.id,
        identityKey,
        rows
      );

      const valuesByKey = collectValuesByKey(rows);
      const newKeysProblem = newKeysRefusal([...valuesByKey.keys()].filter((key) => !existingByKey.has(key)));
      if (newKeysProblem) return refuse(newKeysProblem);

      const planned = resolveAttributeTypes(valuesByKey, existingByKey);
      if (planned.issues.length > 0) return refuse({ reason: "invalid_values", issues: planned.issues });

      const plan = planRows(rows, identityKey, matches, takenOtherValues);
      const settled = await settleNewKeysUnderLock(tx, directory.id, {
        plan,
        valuesByKey,
        existingByKey,
        types: planned.types,
        upserts: keysToUpsert(plan, existingByKey, planned.types),
        maxAttributeKeys,
      });
      if ("reason" in settled) return refuse(settled);
      const { upserts } = settled;

      const attributeKeyIds = new Map([...existingByKey.values()].map((key) => [key.key, key.id]));
      const storedTypes =
        upserts.size > 0
          ? await upsertAttributeKeysInBatches(tx, upserts, workspaceId, directory.id, attributeKeyIds)
          : new Map<string, TContactAttributeDataType>();
      const types = typesAsStored(settled.types, upserts, storedTypes, valuesByKey, existingByKey);

      if (plan.creates.length > 0) {
        // The directory owns each contact; the workspace records where it was created.
        await tx.contact.createMany({
          data: plan.creates.map(({ contactId }) => ({
            id: contactId,
            directoryId: directory.id,
            workspaceId,
          })),
        });
      }

      const attributeRows = attributeRowsOf(plan, attributeKeyIds, types);
      if (attributeRows.length > 0) await upsertAttributesInBatches(tx, attributeRows);

      if (plan.updates.length > 0) {
        // A changed contact's `updatedAt` moves, as a single update moves it, so a later
        // `expectedUpdatedAt` precondition sees the change.
        const changedIds = plan.updates.map(({ contactId }) => contactId);
        await tx.$executeRaw`
          UPDATE "Contact" SET "updated_at" = ${new Date().toISOString()}::timestamp
          WHERE "id" = ANY(${changedIds}::text[])`;
      }

      return { ok: true, rows: plan.outcomes };
    },
    { expectedDirectoryId: directory.id }
  ).catch((error: unknown) => {
    // Thrown inside the transaction, so nothing the batch wrote is kept.
    if (error instanceof BulkAttributeKeyTypeClashError) {
      return refuse({ reason: "invalid_values", issues: error.issues });
    }
    throw error;
  });
};
