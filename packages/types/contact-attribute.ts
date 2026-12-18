import { z } from "zod";
import { ZId } from "./common";

export const ZContactAttribute = z.object({
  id: ZId,
  createdAt: z.date(),
  updatedAt: z.date(),
  attributeKeyId: ZId,
  contactId: ZId,
  value: z.string(),
  valueNumber: z.number().nullable(),
  valueDate: z.date().nullable(),
});
export type TContactAttribute = z.infer<typeof ZContactAttribute>;

export const ZContactAttributes = z.record(z.string(), z.string());
export type TContactAttributes = z.infer<typeof ZContactAttributes>;

export const ZContactAttributesInput = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));
export type TContactAttributesInput = z.infer<typeof ZContactAttributesInput>;

/**
 * The longest contact attribute value stored, in characters (Unicode code points) (ENG-1744).
 * `ContactAttribute.value` sits under a B-tree index on `(attributeKeyId, value)`, whose entries
 * Postgres caps at 2,704 bytes on a default install. A long incompressible value (a token, a hash, a
 * random user id) overflows it and fails the whole write with "index row requires N bytes". 500
 * characters of four-byte UTF-8 are 2,000 bytes, so any value within the cap fits whatever its content.
 *
 * Not a `.max()` on the input schemas: a custom attribute over the cap is truncated, not refused, so
 * the input has to reach the write paths that truncate it. Stored values are not checked on read:
 * some long compressible values fit the index and were stored before the cap.
 */
export const CONTACT_ATTRIBUTE_STORED_VALUE_MAX_LENGTH = 500;

/**
 * The attributes that identify a contact. One over the cap is refused, never truncated: a shortened
 * identity would merge or split contacts.
 */
export const CONTACT_IDENTITY_ATTRIBUTE_KEYS = ["userId", "email"] as const;
export type TContactIdentityAttributeKey = (typeof CONTACT_IDENTITY_ATTRIBUTE_KEYS)[number];

const isContactIdentityAttributeKey = (key: string): key is TContactIdentityAttributeKey =>
  (CONTACT_IDENTITY_ATTRIBUTE_KEYS as readonly string[]).includes(key);

/** Whether `value` has more than `CONTACT_ATTRIBUTE_STORED_VALUE_MAX_LENGTH` code points. */
export const isContactAttributeValueTooLong = (value: string): boolean => {
  // A string never has more code points than code units, so a short one needs no count.
  if (value.length <= CONTACT_ATTRIBUTE_STORED_VALUE_MAX_LENGTH) return false;
  let count = 0;
  for (const _character of value) {
    count += 1;
    if (count > CONTACT_ATTRIBUTE_STORED_VALUE_MAX_LENGTH) return true;
  }
  return false;
};

/** `value` cut to its first `CONTACT_ATTRIBUTE_STORED_VALUE_MAX_LENGTH` code points, never inside a surrogate pair. */
export const truncateContactAttributeValue = (value: string): string => {
  if (value.length <= CONTACT_ATTRIBUTE_STORED_VALUE_MAX_LENGTH) return value;
  let count = 0;
  let end = 0;
  for (const character of value) {
    if (count === CONTACT_ATTRIBUTE_STORED_VALUE_MAX_LENGTH) return value.slice(0, end);
    count += 1;
    end += character.length;
  }
  return value;
};

/**
 * Why an identity attribute (`userId`, `email`) can't take `value`, or null when it can or `key` is not
 * an identity. Names the key and the limit, never the value.
 */
export const getContactIdentityAttributeLengthIssue = (key: string, value: unknown): string | null =>
  isContactIdentityAttributeKey(key) && typeof value === "string" && isContactAttributeValueTooLong(value)
    ? `${key} must be at most ${String(CONTACT_ATTRIBUTE_STORED_VALUE_MAX_LENGTH)} characters`
    : null;
