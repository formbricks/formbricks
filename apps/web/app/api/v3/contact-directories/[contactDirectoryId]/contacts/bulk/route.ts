/**
 * PUT /api/v3/contact-directories/{contactDirectoryId}/contacts/bulk — create or update up to 250
 * contacts of the directory in one transaction, matched on its matching key as the v2 bulk upload
 * matches them, creating missing attribute keys, with a status per row. Write on any workspace linked to
 * the directory; Contacts-licence gated. An unknown directory, or one the caller can't write, answers 403.
 *
 * Thin adapter: the operation, which the MCP `bulk_upsert_contacts` tool calls too, owns the access check,
 * the row cap (422), the per-workspace write budget and the write.
 * Audited once, on the directory: the ids of the contacts written are in the audit's newObject.
 */
import { ZV3ContactDirectoryIdParams } from "@/app/api/v3/contact-directories/lib/schemas";
import { bulkUpsertV3Contacts } from "@/app/api/v3/contacts/lib/bulk-contact-operations";
import { ZV3BulkUpsertContactsBody } from "@/app/api/v3/contacts/lib/write-schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";

export const PUT = withV3ApiWrapper({
  auth: "both",
  action: "bulkCreated",
  targetType: "contactDirectory",
  schemas: { params: ZV3ContactDirectoryIdParams, body: ZV3BulkUpsertContactsBody, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    bulkUpsertV3Contacts({
      contactDirectoryId: parsedInput.params.contactDirectoryId,
      body: parsedInput.body,
      authentication,
      auditLog,
      requestId,
      instance,
    }),
});
