import "server-only";
import { createId } from "@paralleldrive/cuid2";
import type { TContactAttributeDataType } from "@formbricks/types/contact-attribute-key";
import type { TContactDirectoryMatchingKey } from "@/modules/ee/contacts/directories/types";
import { prepareLenientAttributeColumns } from "@/modules/ee/contacts/lib/attribute-storage";
import { pickContactForRow } from "@/modules/ee/contacts/lib/contact-identity";
import { getUniqueValueKey } from "@/modules/ee/contacts/types/contact-api-requests";
import type { TAttributeKeyUpsert, TAttributeUpsertData } from "./directory-contact-bulk-sql";
import type {
  TBulkContactAudit,
  TBulkContactRow,
  TBulkContactRowOutcome,
} from "./directory-contact-bulk-upsert";

/**
 * The bulk contact upsert's plan (`directory-contact-bulk-upsert.ts`): what each row does against the
 * contacts read under the locks, the keys and attribute rows it writes, and the audit of what it changed.
 * Pure: every read happens before, in the upsert's transaction.
 */

export type TExistingKey = {
  id: string;
  key: string;
  name: string | null;
  dataType: TContactAttributeDataType;
};
export type TExistingAttribute = {
  id: string;
  attributeKey: { key: string };
  createdAt: Date;
  value: string;
};
export type TExistingContact = { id: string; attributes: TExistingAttribute[] };

type TRowAttribute = TBulkContactRow["attributes"][number];
type TRowValueChange = { attribute: TRowAttribute; existing?: TExistingAttribute };

export type TPlan = {
  outcomes: TBulkContactRowOutcome[];
  /** The rows that don't fail: the ones whose keys are created (or, with a name, renamed). */
  applied: TBulkContactRow[];
  creates: { contactId: string; row: TBulkContactRow }[];
  updates: { contactId: string; changes: TRowValueChange[] }[];
};

/** Total, locale-independent order, so concurrent writes lock rows in the same order. */
export const compareCodeUnits = (a: string, b: string): number => {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
};

export const valueOf = (row: TBulkContactRow, key: string): string | undefined =>
  row.attributes.find((attr) => attr.attributeKey.key === key)?.value;

/**
 * The values a matched row sets: the ones whose stored form differs from the contact's. A typed key stores
 * its value normalized ("01" on a number key as "1"), so the row's value is compared as it would be stored:
 * a replayed upload then writes and audits nothing.
 */
const changesOf = (
  row: TBulkContactRow,
  contact: TExistingContact,
  types: Map<string, TContactAttributeDataType>
): TRowValueChange[] => {
  const existingByKey = new Map(contact.attributes.map((attr) => [attr.attributeKey.key, attr]));
  return row.attributes.flatMap((attribute) => {
    const existing = existingByKey.get(attribute.attributeKey.key);
    if (existing === undefined) return [{ attribute }];
    // A value sent as it is stored is unchanged, even one over the length cap that predates it: it is
    // left as it is rather than written again, truncated (ENG-1744).
    if (existing.value === attribute.value) return [];
    const stored = prepareLenientAttributeColumns(
      attribute.value,
      types.get(attribute.attributeKey.key) ?? "string"
    ).value;
    return existing.value === stored ? [] : [{ attribute, existing }];
  });
};

/**
 * What each row does, against the contacts and taken values read under the locks. `types` are the planned
 * data types of the batch's keys, which decide how a value compares with the stored one.
 */
export const planRows = (
  rows: TBulkContactRow[],
  identityKey: TContactDirectoryMatchingKey,
  matches: Map<string, TExistingContact[]>,
  takenOtherValues: Set<string>,
  types: Map<string, TContactAttributeDataType>
): TPlan => {
  const otherKey = getUniqueValueKey(identityKey);
  const takes = (attributes: { attributeKey: { key: string }; value: string }[]) =>
    // A blank email or userId holds nothing, so it is never taken (as `uniqueValuesOf` in the single writes).
    attributes.some(
      (attr) => attr.attributeKey.key === otherKey && attr.value !== "" && takenOtherValues.has(attr.value)
    );
  const plan: TPlan = { outcomes: [], applied: [], creates: [], updates: [] };

  for (const row of rows) {
    const identityValue = valueOf(row, identityKey) ?? "";
    const contact = pickContactForRow(matches.get(identityValue) ?? [], valueOf(row, "userId"));
    const changes = contact ? changesOf(row, contact, types) : [];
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
export const keysToUpsert = (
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

/** One written value: the stored attribute row, and the key it is of. */
type TWrittenValue = { key: string; row: TAttributeUpsertData };

/**
 * The attribute rows the plan writes, ordered by contact then key, the order identify locks them in, and
 * the audit of the batch: each created contact's values and each updated contact's changed values, as
 * stored (a typed key's value in its normalized text), with the value each replaced.
 */
export const attributeWritesOf = (
  plan: TPlan,
  attributeKeyIds: Map<string, string>,
  types: Map<string, TContactAttributeDataType>
): { rows: TAttributeUpsertData[]; audit: Omit<TBulkContactAudit, "createdKeys"> } => {
  const now = new Date();
  const write = (
    contactId: string,
    { attributeKey, value }: TRowAttribute,
    existing?: TExistingAttribute
  ): TWrittenValue => {
    const columns = prepareLenientAttributeColumns(value, types.get(attributeKey.key) ?? "string");
    return {
      key: attributeKey.key,
      row: {
        id: existing?.id ?? createId(),
        contactId,
        attributeKeyId: attributeKeyIds.get(attributeKey.key) ?? "",
        value: columns.value,
        valueNumber: columns.valueNumber,
        valueDate: columns.valueDate,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      },
    };
  };

  const created = plan.creates.map(({ contactId, row }) => ({
    contactId,
    written: row.attributes.map((attr) => write(contactId, attr)),
  }));
  const updated = plan.updates.map(({ contactId, changes }) => ({
    contactId,
    changes,
    written: changes.map(({ attribute, existing }) => write(contactId, attribute, existing)),
  }));

  const rows = [...created, ...updated]
    .flatMap(({ written }) => written.map(({ row }) => row))
    .sort(
      (a, b) =>
        compareCodeUnits(a.contactId, b.contactId) || compareCodeUnits(a.attributeKeyId, b.attributeKeyId)
    );

  return {
    rows,
    audit: {
      created: created.map(({ contactId, written }) => ({
        contactId,
        values: Object.fromEntries(written.map(({ key, row }) => [key, row.value])),
      })),
      updated: updated.map(({ contactId, changes, written }) => ({
        contactId,
        changes: written.map(({ key, row }, index) => ({
          key,
          from: changes[index].existing?.value ?? null,
          to: row.value,
        })),
      })),
    },
  };
};
