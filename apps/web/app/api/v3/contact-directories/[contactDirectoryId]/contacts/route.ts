/**
 * GET /api/v3/contact-directories/{contactDirectoryId}/contacts — the directory's contacts (ADR 0065),
 * filtered, searched, sorted and counted on the server. Read on any workspace linked to the directory;
 * Contacts-licence gated. An unknown directory, or one the caller can't reach, answers 403.
 *
 * POST — create a contact from its attribute values. Write on any workspace linked to the directory.
 *
 * Thin adapters: the operations, which the MCP `list_contacts` and `create_contact` tools call too, own
 * the parsing of the bracket query, the access check and the write.
 */
import { ZV3ContactDirectoryIdParams } from "@/app/api/v3/contact-directories/lib/schemas";
import { createV3Contact } from "@/app/api/v3/contacts/lib/contact-operations";
import { listV3Contacts } from "@/app/api/v3/contacts/lib/operations";
import { ZV3CreateContactBody } from "@/app/api/v3/contacts/lib/write-schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { params: ZV3ContactDirectoryIdParams },
  handler: async ({ req, authentication, parsedInput, requestId, instance }) =>
    listV3Contacts({
      contactDirectoryId: parsedInput.params.contactDirectoryId,
      searchParams: new URL(req.url).searchParams,
      authentication,
      requestId,
      instance,
    }),
});

export const POST = withV3ApiWrapper({
  auth: "both",
  action: "created",
  targetType: "contact",
  schemas: { params: ZV3ContactDirectoryIdParams, body: ZV3CreateContactBody, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    createV3Contact({
      contactDirectoryId: parsedInput.params.contactDirectoryId,
      body: parsedInput.body,
      authentication,
      auditLog,
      requestId,
      instance,
    }),
});
