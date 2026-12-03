/**
 * GET /api/v3/workspaces — the workspaces the caller can access, each with the contact directory it uses.
 *
 * Thin adapter over the operation the MCP `list_workspaces` tool calls. It takes no input, so it has no
 * IDOR surface: the list always comes from the caller's own memberships or key grants.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { listV3Workspaces } from "./lib/operations";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { query: ZV3EmptyQuery },
  handler: async ({ authentication, requestId, instance }) =>
    listV3Workspaces({ authentication, requestId, instance }),
});
