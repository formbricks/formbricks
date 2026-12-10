/**
 * GET /api/v3/workspaces — the workspaces the caller can access, each with the contact directory it uses.
 *
 * Thin adapter over the operation the MCP `list_workspaces` tool calls. It takes only a page (`limit`,
 * `cursor`), so it has no IDOR surface: the list always comes from the caller's own memberships or key
 * grants.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { listV3Workspaces } from "./lib/operations";
import { ZV3WorkspacesListQuery } from "./lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  allowOrganizationOnlyApiKey: true,
  schemas: { query: ZV3WorkspacesListQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    listV3Workspaces({ authentication, query: parsedInput.query, requestId, instance }),
});
