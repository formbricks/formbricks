import "server-only";
import { logger } from "@formbricks/logger";
import type { TContactAttributeDataType } from "@formbricks/types/contact-attribute-key";
import { isSafeIdentifier } from "@formbricks/types/safe-identifier";
import { isReservedFutureDefaultAttributeKey } from "@/modules/ee/contacts/lib/attribute-key-policy";
import { prepareAttributeColumnsForStorage } from "@/modules/ee/contacts/lib/attribute-storage";
import { detectAttributeDataType } from "@/modules/ee/contacts/lib/detect-attribute-type";
import type {
  TBulkContactRefusal,
  TBulkContactRow,
  TBulkContactValueIssue,
} from "./directory-contact-bulk-upsert";

/**
 * The bulk contact upsert's checks of the batch's attribute keys (`directory-contact-bulk-upsert.ts`):
 * the data type each key takes, the values a key can't store, and new key names the directory refuses.
 */

/** Each key's values in the batch, with their rows; empty values are skipped (they carry no type). */
export const collectValuesByKey = (
  rows: TBulkContactRow[]
): Map<string, { index: number; value: string }[]> => {
  const byKey = new Map<string, { index: number; value: string }[]>();
  rows.forEach((row, index) => {
    for (const { attributeKey, value } of row.attributes) {
      const values = byKey.get(attributeKey.key) ?? [];
      if (value.trim() !== "") values.push({ index, value });
      byKey.set(attributeKey.key, values);
    }
  });
  return byKey;
};

const failsType = (value: string, dataType: TContactAttributeDataType): boolean => {
  const columns = prepareAttributeColumnsForStorage(value, dataType);
  return (
    (dataType === "number" && columns.valueNumber === null) ||
    (dataType === "date" && columns.valueDate === null)
  );
};

/**
 * Each key's data type: an existing key keeps its own; a new key takes the type of its first value,
 * falling back to `string` when another value doesn't fit. Values an existing key can't store are
 * returned as issues.
 */
export const resolveAttributeTypes = (
  valuesByKey: Map<string, { index: number; value: string }[]>,
  existingByKey: Map<string, { dataType: TContactAttributeDataType }>
): { types: Map<string, TContactAttributeDataType>; issues: TBulkContactValueIssue[] } => {
  const types = new Map<string, TContactAttributeDataType>();
  const issues: TBulkContactValueIssue[] = [];
  const warnings: string[] = [];

  for (const [key, values] of valuesByKey) {
    const existing = existingByKey.get(key);
    const dataType = existing?.dataType ?? (values[0] ? detectAttributeDataType(values[0].value) : "string");
    const invalid = dataType === "string" ? [] : values.filter(({ value }) => failsType(value, dataType));

    if (invalid.length === 0) types.set(key, dataType);
    else if (existing) issues.push({ key, dataType, values: invalid });
    else {
      types.set(key, "string");
      warnings.push(
        `New attribute "${key}" has mixed or invalid values for type "${dataType}", treating as string type`
      );
    }
  }

  if (warnings.length > 0) logger.warn({ errors: warnings }, "Type validation warnings during bulk upload");
  return { types, issues };
};

/** The batch's own refusal over the new keys: unsafe names first, then reserved ones. */
export const newKeysRefusal = (newKeys: string[]): TBulkContactRefusal | null => {
  const invalid = newKeys.filter((key) => !isSafeIdentifier(key));
  if (invalid.length > 0) return { reason: "invalid_new_keys", keys: invalid };
  const reserved = newKeys.filter(isReservedFutureDefaultAttributeKey);
  if (reserved.length > 0) return { reason: "reserved_keys", keys: reserved };
  return null;
};
