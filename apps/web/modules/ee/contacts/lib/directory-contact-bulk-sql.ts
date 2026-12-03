import "server-only";
import { createId } from "@paralleldrive/cuid2";
import type { Prisma } from "@formbricks/database/prisma";
import type { TContactAttributeDataType } from "@formbricks/types/contact-attribute-key";

/**
 * The batched SQL writes of the bulk contact upsert (`directory-contact-bulk-upsert.ts`): its attribute
 * keys and its attribute values, each in batches of `BATCH_SIZE` rows, in the caller's transaction.
 */

const BATCH_SIZE = 10000;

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
 */
export const upsertAttributeKeysInBatches = async (
  tx: Prisma.TransactionClient,
  upserts: Map<string, { key: string; name: string; dataType: TContactAttributeDataType }>,
  workspaceId: string,
  directoryId: string,
  attributeKeyIds: Map<string, string>
): Promise<void> => {
  const keysArray = Array.from(upserts.values());

  for (let i = 0; i < keysArray.length; i += BATCH_SIZE) {
    const batch = keysArray.slice(i, i + BATCH_SIZE);

    // Bind each column as one typed `text[]` parameter. Wrapping a JS array in `ARRAY[${…}]` makes the
    // pg adapter send it as a single text value, so `unnest` yields one `{"a","b"}` string (ENG-3549).
    const ids = batch.map(() => createId());
    const keys = batch.map((k) => k.key);
    const names = batch.map((k) => k.name);
    const dataTypes = batch.map((k) => k.dataType);

    const upsertedKeys = await tx.$queryRaw<{ id: string; key: string }[]>`
      INSERT INTO "ContactAttributeKey" ("id", "key", "name", "workspaceId", "directoryId", "dataType", "created_at", "updated_at")
      SELECT
        unnest(${ids}::text[]),
        unnest(${keys}::text[]),
        unnest(${names}::text[]),
        ${workspaceId},
        ${directoryId},
        unnest(${dataTypes}::text[]::"ContactAttributeDataType"[]),
        NOW(),
        NOW()
      ON CONFLICT ("directoryId", "key")
      DO UPDATE SET
        "name" = EXCLUDED."name",
        "updated_at" = NOW()
      RETURNING "id", "key"
    `;

    for (const key of upsertedKeys) attributeKeyIds.set(key.key, key.id);
  }
};

/** Upserts contact attributes in batches using raw SQL. */
export const upsertAttributesInBatches = async (
  tx: Prisma.TransactionClient,
  attributesToUpsert: TAttributeUpsertData[]
): Promise<void> => {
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

    await tx.$executeRaw`
      INSERT INTO "ContactAttribute" (
        "id", "created_at", "updated_at", "contactId", "value", "valueNumber", "valueDate", "attributeKeyId"
      )
      SELECT
        unnest(${ids}::text[]),
        unnest(${createdAts}::text[])::timestamp,
        unnest(${updatedAts}::text[])::timestamp,
        unnest(${contactIds}::text[]),
        unnest(${values}::text[]),
        unnest(${valueNumbers}::text[])::double precision,
        unnest(${valueDates}::text[])::timestamp,
        unnest(${attributeKeyIds}::text[])
      ON CONFLICT ("contactId", "attributeKeyId") DO UPDATE SET
        "value" = EXCLUDED."value",
        "valueNumber" = EXCLUDED."valueNumber",
        "valueDate" = EXCLUDED."valueDate",
        "updated_at" = EXCLUDED."updated_at"
    `;
  }
};
