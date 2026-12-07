/**
 * GET /api/v3/contact-directories/{contactDirectoryId}/contact-attribute-keys — the directory's contact
 * attribute keys (ADR 0069), with server-side search, `dataType`/`type` filters, sorting and an optional
 * total. Read on any workspace linked to the directory; Contacts-licence gated. Lets API/MCP clients
 * discover the `contactAttributeKey` values app-survey targeting filters reference.
 *
 * POST — add a custom attribute key to the directory. Write on any workspace linked to the directory.
 *
 * Thin adapters: the orchestration lives in the operations, which the MCP `list_contact_attribute_keys`
 * and `create_contact_attribute_key` tools call too.
 */
import { createV3ContactAttributeKey } from "@/app/api/v3/contact-attribute-keys/lib/key-operations";
import { listV3ContactAttributeKeys } from "@/app/api/v3/contact-attribute-keys/lib/operations";
import { ZV3CreateContactAttributeKeyBody } from "@/app/api/v3/contact-attribute-keys/lib/write-schemas";
import { ZV3ContactDirectoryIdParams } from "@/app/api/v3/contact-directories/lib/schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { params: ZV3ContactDirectoryIdParams },
  handler: async ({ req, authentication, parsedInput, requestId, instance }) =>
    listV3ContactAttributeKeys({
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
  targetType: "contactAttributeKey",
  schemas: {
    params: ZV3ContactDirectoryIdParams,
    body: ZV3CreateContactAttributeKeyBody,
    query: ZV3EmptyQuery,
  },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    createV3ContactAttributeKey({
      contactDirectoryId: parsedInput.params.contactDirectoryId,
      body: parsedInput.body,
      authentication,
      auditLog,
      requestId,
      instance,
    }),
});
