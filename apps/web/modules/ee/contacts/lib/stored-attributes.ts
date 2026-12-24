import { TContactAttributes } from "@formbricks/types/contact-attribute";
import { TContactAttributeDataType } from "@formbricks/types/contact-attribute-key";
import { readAttributeValue } from "@/modules/ee/contacts/lib/attribute-storage";

/**
 * One attribute value of a contact as stored, with its key and the key's data type. A caller that
 * already loaded these hands them to `updateAttributes`, which then neither re-reads nor rewrites
 * them (ENG-7955).
 */
export type TStoredContactAttribute = {
  id: string;
  updatedAt: Date;
  attributeKeyId: string;
  key: string;
  dataType: TContactAttributeDataType;
  value: string;
  valueNumber: number | null;
  valueDate: Date | null;
};

type TTypedColumns = Pick<TStoredContactAttribute, "value" | "valueNumber" | "valueDate">;

/** The stored attributes in the shape `getContactAttributes` returns. */
export const toContactAttributes = (storedAttributes: TStoredContactAttribute[]): TContactAttributes =>
  Object.fromEntries(
    storedAttributes.map((attribute) => [attribute.key, readAttributeValue(attribute, attribute.dataType)])
  );

/** Whether a write would set exactly the typed columns already stored. */
export const hasSameAttributeValue = (stored: TTypedColumns | undefined, columns: TTypedColumns): boolean =>
  // `value` is never undefined on a write, so a missing stored row fails the first comparison.
  stored?.value === columns.value &&
  stored.valueNumber === columns.valueNumber &&
  (stored.valueDate?.getTime() ?? null) === (columns.valueDate?.getTime() ?? null);

/**
 * The writes that would change a stored row, matched on the row's attribute key id. Without stored
 * attributes every write is kept, so a caller that loaded nothing writes as before.
 */
export const selectChangedWrites = <TWrite extends { attributeKeyId: string; columns: TTypedColumns }>(
  writes: TWrite[],
  storedAttributes: TStoredContactAttribute[] | undefined
): TWrite[] => {
  if (!storedAttributes) return writes;
  const storedByKeyId = new Map(storedAttributes.map((attribute) => [attribute.attributeKeyId, attribute]));
  return writes.filter(
    ({ attributeKeyId, columns }) => !hasSameAttributeValue(storedByKeyId.get(attributeKeyId), columns)
  );
};
