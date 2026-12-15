import { z } from "zod";
import {
  zCreateContactAttributeKeyRequest,
  zPatchContactAttributeKeyRequest,
} from "@formbricks/api-v3-schemas";
import { contactDirectoryIdField } from "./audience-schemas";

/**
 * Input schemas for the contact attribute key tools (ENG-7746): read, create and update one attribute key
 * of a contact directory. Each field is the generated v3 request field, so the tool and the REST contract
 * can't drift; the operation's own schema (`write-schemas.ts`) still runs on the body. The directory id is
 * authorized by the operation, never trusted. The read-only `key` and `dataType` of the REST PATCH are left
 * out of the update tool: sending them could only ever be refused or change nothing.
 */

const contactAttributeKeyIdField = z
  .cuid2()
  .describe("Contact attribute key ID: id from list_contact_attribute_keys or create_contact_attribute_key.");

const create = zCreateContactAttributeKeyRequest.shape;
const patch = zPatchContactAttributeKeyRequest.shape;

export const ZMcpGetContactAttributeKeyInput = z.strictObject({
  contactDirectoryId: contactDirectoryIdField("the attribute key belongs to"),
  contactAttributeKeyId: contactAttributeKeyIdField,
});
export type TMcpGetContactAttributeKeyInput = z.infer<typeof ZMcpGetContactAttributeKeyInput>;

export const ZMcpCreateContactAttributeKeyInput = z.strictObject({
  contactDirectoryId: contactDirectoryIdField("to create the attribute key in"),
  key: create.key.describe(
    "The attribute's identifier, used by contacts and targeting filters: lowercase letters, digits and underscores, starting with a letter. Can't be changed later."
  ),
  name: create.name.describe("Display name; defaults to the key in title case."),
  description: create.description.describe("What the attribute holds."),
  dataType: create.dataType.describe(
    "The type of the values: string (default), number or date. Can't be changed later."
  ),
});
export type TMcpCreateContactAttributeKeyInput = z.infer<typeof ZMcpCreateContactAttributeKeyInput>;

export const ZMcpUpdateContactAttributeKeyInput = z.strictObject({
  contactDirectoryId: contactDirectoryIdField("the attribute key belongs to"),
  contactAttributeKeyId: contactAttributeKeyIdField,
  name: patch.name.describe("New display name; left out, it stays as it is."),
  description: patch.description.describe("New description; null clears it, left out it stays as it is."),
  expectedUpdatedAt: patch.expectedUpdatedAt.describe(
    "The key's updatedAt from your last read: the change is refused with 409 if it changed since."
  ),
});
export type TMcpUpdateContactAttributeKeyInput = z.infer<typeof ZMcpUpdateContactAttributeKeyInput>;
