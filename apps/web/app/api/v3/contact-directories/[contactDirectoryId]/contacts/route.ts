/**
 * GET /api/v3/contact-directories/{contactDirectoryId}/contacts — the directory's contacts (ADR 0065),
 * filtered, searched, sorted and counted on the server. Read on any workspace linked to the directory;
 * Contacts-licence gated. An unknown directory, or one the caller can't reach, answers 403.
 *
 * Thin adapter: the operation, which the MCP `list_contacts` tool calls too, parses the bracket query.
 */
import { ZV3ContactDirectoryIdParams } from "@/app/api/v3/contact-directories/lib/schemas";
import { listV3Contacts } from "@/app/api/v3/contacts/lib/operations";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";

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
