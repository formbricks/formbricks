/**
 * GET /api/v3/contact-directories/{contactDirectoryId} — one contact directory (ADR 0065). An unknown
 * directory, or one the caller can't reach, answers 403.
 *
 * Thin adapter: the orchestration lives in the operation, which the MCP `get_contact_directory` tool
 * calls too.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { getV3ContactDirectory } from "../lib/operations";
import { ZV3ContactDirectoryIdParams } from "../lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { params: ZV3ContactDirectoryIdParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    getV3ContactDirectory({
      contactDirectoryId: parsedInput.params.contactDirectoryId,
      authentication,
      requestId,
      instance,
    }),
});
