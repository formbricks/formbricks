/**
 * GET /api/v3/contact-directories/{contactDirectoryId}/contact-attribute-keys — the directory's contact
 * attribute keys (ADR 0065), with server-side search, `dataType`/`type` filters, sorting and an optional
 * total. Read on any workspace linked to the directory; Contacts-licence gated. Lets API/MCP clients
 * discover the `contactAttributeKey` values app-survey targeting filters reference.
 *
 * Thin adapter: the orchestration lives in the operation, which the MCP `list_contact_attribute_keys`
 * tool calls too.
 */
import { listV3ContactAttributeKeys } from "@/app/api/v3/contact-attribute-keys/lib/operations";
import { ZV3ContactDirectoryIdParams } from "@/app/api/v3/contact-directories/lib/schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";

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
