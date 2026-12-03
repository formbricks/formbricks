import { ATTRIBUTE_KEY_MAX_LENGTH } from "@/app/api/internal/contact-attribute-keys/schemas";
import { CSV_IMPORT_MAX_VALUE_LENGTH } from "@/modules/ee/contacts/lib/csv-import-limits";

/**
 * The caps of a v3 contact write (create, update, and the bulk rows that reuse them), in one place. Each
 * is published in the contract (`ContactAttributesInput`, `CreateContactRequest`) and has a boundary test.
 * Generous: a directory holds far fewer keys than a contact may name, and a value the app's CSV import
 * accepts is accepted here.
 */

/** Attributes in one contact write. */
export const V3_CONTACT_MAX_ATTRIBUTES = 250;

/** Characters in an attribute key: the longest key the app lets anyone create. */
export const V3_CONTACT_MAX_ATTRIBUTE_KEY_LENGTH = ATTRIBUTE_KEY_MAX_LENGTH;

/** Characters in a string value: the longest cell the app's CSV import takes. */
export const V3_CONTACT_MAX_ATTRIBUTE_VALUE_LENGTH = CSV_IMPORT_MAX_VALUE_LENGTH;

/** Rows in one bulk upsert (`PUT …/contacts/bulk`), as in the v2 bulk upload. More answers 422. */
export const V3_CONTACTS_BULK_MAX_ROWS = 250;
