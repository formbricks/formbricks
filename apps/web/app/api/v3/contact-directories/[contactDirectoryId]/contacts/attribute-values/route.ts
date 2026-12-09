/**
 * GET /api/v3/contact-directories/{contactDirectoryId}/contacts/attribute-values — the distinct values
 * of one contact attribute in the directory (ADR 0070), for quick-filter value pickers. Read on any
 * workspace linked to the directory; Contacts-licence gated.
 *
 * Thin adapter: the orchestration lives in the operation, which the MCP `list_contact_attribute_values`
 * tool calls too.
 */
import { ZV3ContactDirectoryIdParams } from "@/app/api/v3/contact-directories/lib/schemas";
import { listV3ContactAttributeValues } from "@/app/api/v3/contacts/attribute-values/lib/operations";
import { ZV3ContactAttributeValuesQuery } from "@/app/api/v3/contacts/attribute-values/lib/schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { params: ZV3ContactDirectoryIdParams, query: ZV3ContactAttributeValuesQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    listV3ContactAttributeValues({
      contactDirectoryId: parsedInput.params.contactDirectoryId,
      query: parsedInput.query,
      authentication,
      requestId,
      instance,
    }),
});
