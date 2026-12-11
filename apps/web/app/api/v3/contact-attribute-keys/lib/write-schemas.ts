import { z } from "zod";
import {
  zCreateContactAttributeKeyRequest,
  zGetContactAttributeKeyV3Path,
  zPatchContactAttributeKeyRequest,
} from "@formbricks/api-v3-schemas";

/**
 * The request schemas of the v3 attribute key writes (`POST …/contact-attribute-keys`, `GET`, `PATCH` and
 * `DELETE …/contact-attribute-keys/{contactAttributeKeyId}`). The shapes, caps and the key's pattern are
 * generated from the contract (`@formbricks/api-v3-schemas`); this module adds only what a generated
 * schema cannot carry, each answering 400:
 *
 * - strictness for the path parameters, which the generator emits stripping;
 * - no U+0000 in a name, description or key, which PostgreSQL can't store in `text`.
 *
 * Everything that needs the directory (a taken key, a reserved key, the key cap, a read-only field) is
 * checked by the operations, and answers 409 or 422.
 */

export const ZV3ContactAttributeKeyIdParams = z.strictObject(zGetContactAttributeKeyV3Path.shape);
export type TV3ContactAttributeKeyIdParams = z.infer<typeof ZV3ContactAttributeKeyIdParams>;

const NULL_BYTE = "\u0000";

const refineNoNullBytes = (body: Record<string, unknown>, ctx: z.RefinementCtx): void => {
  for (const field of ["key", "name", "description"] as const) {
    const value = body[field];
    if (typeof value === "string" && value.includes(NULL_BYTE)) {
      ctx.addIssue({ code: "custom", message: "Text must not contain NULL bytes", path: [field] });
    }
  }
};

export const ZV3CreateContactAttributeKeyBody =
  zCreateContactAttributeKeyRequest.superRefine(refineNoNullBytes);
export type TV3CreateContactAttributeKeyBody = z.infer<typeof ZV3CreateContactAttributeKeyBody>;

export const ZV3PatchContactAttributeKeyBody =
  zPatchContactAttributeKeyRequest.superRefine(refineNoNullBytes);
export type TV3PatchContactAttributeKeyBody = z.infer<typeof ZV3PatchContactAttributeKeyBody>;
