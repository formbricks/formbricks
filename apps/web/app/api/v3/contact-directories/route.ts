/**
 * GET /api/v3/contact-directories — the organization's contact directories (ADR 0065).
 *
 * Thin adapter: the orchestration lives in the operation, which the MCP `list_contact_directories` tool
 * calls too.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { listV3ContactDirectories } from "./lib/operations";
import { ZV3ContactDirectoryListQuery } from "./lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { query: ZV3ContactDirectoryListQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    listV3ContactDirectories({ query: parsedInput.query, authentication, requestId, instance }),
});
