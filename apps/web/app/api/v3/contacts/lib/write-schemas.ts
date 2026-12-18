import { z } from "zod";
import {
  zBulkUpsertContactsRequest,
  zCreateContactRequest,
  zGetContactV3Path,
  zPatchContactRequest,
} from "@formbricks/api-v3-schemas";
import {
  CONTACT_IDENTITY_ATTRIBUTE_KEYS,
  getContactIdentityAttributeLengthIssue,
} from "@formbricks/types/contact-attribute";
import { V3_CONTACT_MAX_ATTRIBUTES, V3_CONTACT_MAX_ATTRIBUTE_KEY_LENGTH } from "./limits";

/**
 * The request schemas of the v3 contact writes (`POST …/contacts`, `GET`, `PATCH` and `DELETE
 * …/contacts/{contactId}`, `PUT …/contacts/bulk`). The shapes are generated from the contract (`@formbricks/api-v3-schemas`);
 * this module adds only what a generated schema cannot carry, each answering 400:
 *
 * - strictness for the path parameters, which the generator emits stripping;
 * - the attribute count (`maxProperties`, pinned in `EXPECTED_UNENFORCED`), and a key's length and
 *   non-emptiness, which the contract states in prose;
 * - no U+0000 anywhere, which PostgreSQL can't store in `text`;
 * - a `userId` or `email` of at most 500 characters on create (ENG-1744). PATCH and bulk compare
 *   overlong identities with the stored contact before deciding whether to refuse them.
 *
 * Other checks that need the directory (the matching key, unknown keys, a value's type, uniqueness) are
 * handled by the operations and answer 422 or 409.
 */

export const ZV3ContactIdParams = z.strictObject(zGetContactV3Path.shape);
export type TV3ContactIdParams = z.infer<typeof ZV3ContactIdParams>;

const NULL_BYTE = "\u0000";

const refineAttributes = (
  attributes: Record<string, unknown>,
  ctx: z.RefinementCtx,
  bulkIndex?: number
): void => {
  const at = bulkIndex === undefined ? ["attributes"] : ["contacts", bulkIndex, "attributes"];
  const keys = Object.keys(attributes);
  if (keys.length > V3_CONTACT_MAX_ATTRIBUTES) {
    ctx.addIssue({
      code: "custom",
      message: `At most ${V3_CONTACT_MAX_ATTRIBUTES} attributes`,
      path: at,
    });
  }
  for (const key of keys) {
    if (key.length === 0 || key.length > V3_CONTACT_MAX_ATTRIBUTE_KEY_LENGTH) {
      ctx.addIssue({
        code: "custom",
        message: `An attribute key must be 1 to ${V3_CONTACT_MAX_ATTRIBUTE_KEY_LENGTH} characters`,
        path: [...at, key],
      });
    }
    const value = attributes[key];
    if (key.includes(NULL_BYTE) || (typeof value === "string" && value.includes(NULL_BYTE))) {
      ctx.addIssue({
        code: "custom",
        message: "Text must not contain NULL bytes",
        path: [...at, key],
      });
    }
  }
};

export const ZV3CreateContactBody = zCreateContactRequest.superRefine((body, ctx) => {
  refineAttributes(body.attributes, ctx);
  for (const key of CONTACT_IDENTITY_ATTRIBUTE_KEYS) {
    const message = getContactIdentityAttributeLengthIssue(key, body.attributes[key]);
    if (message) ctx.addIssue({ code: "custom", message, path: ["attributes", key] });
  }
});
export type TV3CreateContactBody = z.infer<typeof ZV3CreateContactBody>;

export const ZV3PatchContactBody = zPatchContactRequest.superRefine((body, ctx) =>
  refineAttributes(body.attributes, ctx)
);
export type TV3PatchContactBody = z.infer<typeof ZV3PatchContactBody>;

/**
 * `PUT …/contacts/bulk`: the generated rows, each held to the single-contact caps. The row count is not
 * capped here: the contract answers more than `V3_CONTACTS_BULK_MAX_ROWS` rows with 422
 * `limit_exceeded`, which the operation returns, while a parse failure is a 400. The wrapper's array
 * budget and body limit still bound the request.
 */
export const ZV3BulkUpsertContactsBody = z
  .strictObject({ contacts: z.array(zBulkUpsertContactsRequest.shape.contacts.element).min(1) })
  .superRefine((body, ctx) => {
    body.contacts.forEach((row, index) => refineAttributes(row.attributes, ctx, index));
  });
export type TV3BulkUpsertContactsBody = z.infer<typeof ZV3BulkUpsertContactsBody>;
