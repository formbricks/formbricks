import { z } from "zod";
import {
  zBulkUpsertContactsRequest,
  zContactAttributesInput,
  zCreateContactRequest,
  zPatchContactAttributesInput,
  zPatchContactRequest,
} from "@formbricks/api-v3-schemas";
import { contactDirectoryIdField } from "./audience-schemas";

/**
 * Input schemas for the contact tools (ENG-7746): read, create and update one contact of a contact
 * directory, and bulk upsert its contacts. Each extends the generated v3 request body, so the tool and the REST contract can't drift;
 * the operation's own schema (`write-schemas.ts`) still runs on the body, with its caps. The directory id
 * is authorized by the operation, never trusted.
 */

const contactIdField = z.cuid2().describe("Contact ID: id from list_contacts or create_contact.");

export const ZMcpGetContactInput = z.strictObject({
  contactDirectoryId: contactDirectoryIdField("the contact belongs to"),
  contactId: contactIdField,
});
export type TMcpGetContactInput = z.infer<typeof ZMcpGetContactInput>;

export const ZMcpCreateContactInput = zCreateContactRequest.extend({
  contactDirectoryId: contactDirectoryIdField("to create the contact in"),
  attributes: zContactAttributesInput.describe(
    "Attribute values keyed by attribute key (keys from list_contact_attribute_keys). The directory's matchingKey (email or userId) is required. A number key takes a JSON number, a date key an ISO 8601 string. Unknown keys are refused, never created."
  ),
});
export type TMcpCreateContactInput = z.infer<typeof ZMcpCreateContactInput>;

export const ZMcpUpdateContactInput = zPatchContactRequest.extend({
  contactDirectoryId: contactDirectoryIdField("the contact belongs to"),
  contactId: contactIdField,
  attributes: zPatchContactAttributesInput.describe(
    "Attribute values to set, keyed by attribute key; keys you leave out keep their value, and null removes the contact's value for a key. The directory's matchingKey can be changed but not removed."
  ),
  expectedUpdatedAt: zPatchContactRequest.shape.expectedUpdatedAt.describe(
    "The contact's updatedAt from your last read: the change is refused with 409 if the contact changed since."
  ),
});
export type TMcpUpdateContactInput = z.infer<typeof ZMcpUpdateContactInput>;

export const ZMcpBulkUpsertContactsInput = zBulkUpsertContactsRequest.extend({
  contactDirectoryId: contactDirectoryIdField("to create or update the contacts in"),
  contacts: zBulkUpsertContactsRequest.shape.contacts.describe(
    "1 to 250 rows, each { attributes } keyed by attribute key. Every row needs the directory's matchingKey (email or userId); a row matching an existing contact updates it (the one with the row's userId, else the oldest), otherwise it creates one. Keys the directory lacks are created. No email or userId may repeat across rows."
  ),
});
export type TMcpBulkUpsertContactsInput = z.infer<typeof ZMcpBulkUpsertContactsInput>;
