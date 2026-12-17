import "server-only";
import { createId } from "@paralleldrive/cuid2";
import { Prisma } from "@formbricks/database/prisma";
import type { TContactAttributeDataType } from "@formbricks/types/contact-attribute-key";
import { compareCodeUnits } from "./directory-contact-bulk-plan";

/**
 * The batched SQL writes of the bulk contact upsert (`directory-contact-bulk-upsert.ts`): its attribute
 * keys and its attribute values, each in batches of `BATCH_SIZE` rows, in the caller's transaction.
 */

const BATCH_SIZE = 10000;

/** A key the batch writes: created when missing; `rename` says whether an existing one takes `name`. */
export type TAttributeKeyUpsert = {
  key: string;
  name: string;
  dataType: TContactAttributeDataType;
  rename: boolean;
};

export type TAttributeUpsertData = {
  id: string;
  contactId: string;
  attributeKeyId: string;
  value: string;
  valueNumber: number | null;
  valueDate: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * Upserts attribute keys of the directory in batches using raw SQL. A new key records `workspaceId` as
 * the workspace it was created from.
 *
 * The conflict target is the `(directoryId, key)` unique index, which the migration runner builds
 * concurrently after the migrations (`ONLINE_INDEXES`). Postgres needs that exact index to exist and be
 * valid, or the insert fails with "no unique or exclusion constraint matching the ON CONFLICT
 * specification". The old `(key, workspaceId)` unique stays until 7.0: a row that hit only that one
 * would raise instead of upserting, but that needs the same workspace to own the key in another
 * directory. Joining a directory clears the workspace id from the keys it left in another one
 * (`releaseOtherDirectoryRows` in the directories module), so that can't happen.
 *
 * Keys are written in code-unit order, the order every writer takes their locks in.
 *
 * A key that already exists keeps its data type, and its name unless the upsert renames it. Returns each
 * key's stored data type, so a caller that planned a key as new sees the type a key created meanwhile
 * has, with no extra read, and the keys this INSERT created (`xmax = 0` marks a row the statement
 * inserted rather than updated on conflict), which the audit records.
 */
export const upsertAttributeKeysInBatches = async (
  tx: Prisma.TransactionClient,
  upserts: Map<string, TAttributeKeyUpsert>,
  workspaceId: string,
  directoryId: string,
  attributeKeyIds: Map<string, string>
): Promise<{ storedTypes: Map<string, TContactAttributeDataType>; createdKeys: string[] }> => {
  // In code-unit order, so two uploads naming the same new keys in opposite orders take the keys' index
  // locks in the same order instead of deadlocking.
  const keysArray = Array.from(upserts.values()).sort((a, b) => compareCodeUnits(a.key, b.key));
  const storedTypes = new Map<string, TContactAttributeDataType>();
  const createdKeys: string[] = [];

  for (let i = 0; i < keysArray.length; i += BATCH_SIZE) {
    const batch = keysArray.slice(i, i + BATCH_SIZE);

    // Bind each column as one typed `text[]` parameter. Wrapping a JS array in `ARRAY[${…}]` makes the
    // pg adapter send it as a single text value, so `unnest` yields one `{"a","b"}` string (ENG-3549).
    const ids = batch.map(() => createId());
    const keys = batch.map((k) => k.key);
    const names = batch.map((k) => k.name);
    const dataTypes = batch.map((k) => k.dataType);
    const renames = batch.map((k) => k.rename);

    const upsertedKeys = await tx.$queryRaw<
      { id: string; key: string; dataType: TContactAttributeDataType; inserted: boolean }[]
    >`
      WITH "input" AS (
        SELECT * FROM unnest(
          ${ids}::text[],
          ${keys}::text[],
          ${names}::text[],
          ${dataTypes}::text[]::"ContactAttributeDataType"[],
          ${renames}::boolean[]
        ) WITH ORDINALITY AS "i"("id", "key", "name", "dataType", "rename", "position")
      )
      INSERT INTO "ContactAttributeKey" ("id", "key", "name", "workspaceId", "directoryId", "dataType", "created_at", "updated_at")
      SELECT "id", "key", "name", ${workspaceId}, ${directoryId}, "dataType", NOW(), NOW() FROM "input"
      ORDER BY "position"
      ON CONFLICT ("directoryId", "key")
      DO UPDATE SET
        -- Correlated per conflicting row: a batch's keys are its distinct attribute names, a few dozen
        -- at most (v3 caps the directory's keys), so the lookup in "input" stays small.
        "name" = CASE
          WHEN (SELECT "rename" FROM "input" WHERE "input"."key" = EXCLUDED."key") THEN EXCLUDED."name"
          ELSE "ContactAttributeKey"."name"
        END,
        "updated_at" = NOW()
      RETURNING "id", "key", "dataType"::text AS "dataType", ("xmax" = 0) AS "inserted"
    `;

    for (const key of upsertedKeys) {
      attributeKeyIds.set(key.key, key.id);
      storedTypes.set(key.key, key.dataType);
      if (key.inserted) createdKeys.push(key.key);
    }
  }
  return { storedTypes, createdKeys };
};

/** Upserts in input order. A guarded retry can update only rows the caller has locked and verified. */
export const upsertAttributesInBatches = async (
  tx: Prisma.TransactionClient,
  attributesToUpsert: TAttributeUpsertData[],
  verifiedExistingIds?: string[]
): Promise<number> => {
  const conflictGuard = verifiedExistingIds
    ? Prisma.sql`WHERE "ContactAttribute"."id" = ANY(${verifiedExistingIds}::text[])`
    : Prisma.empty;
  let written = 0;
  for (let i = 0; i < attributesToUpsert.length; i += BATCH_SIZE) {
    const batch = attributesToUpsert.slice(i, i + BATCH_SIZE);

    const ids = batch.map((a) => a.id);
    const createdAts = batch.map((a) => a.createdAt.toISOString());
    const updatedAts = batch.map((a) => a.updatedAt.toISOString());
    const contactIds = batch.map((a) => a.contactId);
    const values = batch.map((a) => a.value);
    const valueNumbers = batch.map((a) => (a.valueNumber === null ? null : String(a.valueNumber)));
    const valueDates = batch.map((a) => (a.valueDate ? a.valueDate.toISOString() : null));
    const attributeKeyIds = batch.map((a) => a.attributeKeyId);

    written += await tx.$executeRaw`
      INSERT INTO "ContactAttribute" (
        "id", "created_at", "updated_at", "contactId", "value", "valueNumber", "valueDate", "attributeKeyId"
      )
      SELECT
        id, created_at::timestamp, updated_at::timestamp, contact_id, value,
        value_number::double precision, value_date::timestamp, attribute_key_id
      FROM unnest(
        ${ids}::text[], ${createdAts}::text[], ${updatedAts}::text[], ${contactIds}::text[],
        ${values}::text[], ${valueNumbers}::text[], ${valueDates}::text[], ${attributeKeyIds}::text[]
      ) WITH ORDINALITY AS input(
        id, created_at, updated_at, contact_id, value, value_number, value_date, attribute_key_id, position
      )
      ORDER BY position
      ON CONFLICT ("contactId", "attributeKeyId") DO UPDATE SET
        "value" = EXCLUDED."value",
        "valueNumber" = EXCLUDED."valueNumber",
        "valueDate" = EXCLUDED."valueDate",
        "updated_at" = EXCLUDED."updated_at"
      ${conflictGuard}
    `;
  }
  return written;
};
