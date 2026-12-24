import type { McpServer } from "@modelcontextprotocol/server";
import { getV3WorkspaceCustomCss, patchV3WorkspaceCustomCss } from "@/app/api/v3/workspaces/lib/custom-css";
import {
  ZV3CustomCssWarnings,
  ZV3WorkspaceCustomCssResource,
} from "@/app/api/v3/workspaces/lib/custom-css-schemas";
import { listV3Workspaces } from "@/app/api/v3/workspaces/lib/operations";
import { MCP_API_ROUTE } from "@/modules/mcp/constants";
import { getMcpAuthentication, getMcpRequestId, getMcpToolAuthInfo } from "../auth";
import { responseToMcpToolResult } from "../errors";
import { MCP_PERMISSIONS, type TMcpPermission, type TMcpPermissionRequirement } from "../permissions";
import { registerMcpTool } from "./guard-permissions";
import { mcpToolOutput } from "./output-schemas";
import { runMcpMutation } from "./run-mcp-mutation";
import {
  type TMcpGetWorkspaceCustomCssInput,
  type TMcpListWorkspacesInput,
  type TMcpPatchWorkspaceCustomCssInput,
  ZMcpGetWorkspaceCustomCssInput,
  ZMcpListWorkspacesInput,
  ZMcpPatchWorkspaceCustomCssInput,
} from "./schemas";

/**
 * Both workspace custom CSS tools answer the same resource; a write adds the processing `warnings` beside
 * `data`, exactly as the REST PATCH does.
 */
export const ZMcpWorkspaceCustomCssOutput = mcpToolOutput(ZV3WorkspaceCustomCssResource)
  .extend({ warnings: ZV3CustomCssWarnings.optional() })
  .strict();

/** Every permission in the registry at Read: what `list_workspaces` accepts any one of. */
const ANY_PERMISSION_AT_READ = Object.keys(MCP_PERMISSIONS).map(
  (permission): TMcpPermissionRequirement => ({ permission: permission as TMcpPermission, level: "read" })
) as [TMcpPermissionRequirement, ...TMcpPermissionRequirement[]];

export function registerWorkspaceTools(server: McpServer): void {
  // list_workspaces is the workspaceId-discovery prerequisite for every other tool group, so it gates on
  // ANY permission at Read: every grant that gives anything can find the workspaces it reaches (ENG-7153),
  // whichever permission that is (Creatives or Survey styling alone included). The result is derived
  // from the caller's own memberships or key grants, narrowed to the grant's organization & workspace
  // access, so admitting any read permission exposes nothing extra.
  registerMcpTool(
    server,
    "list_workspaces",
    {
      title: "List workspaces",
      description:
        "List the Formbricks workspaces the authenticated user can access, by name, each with the contact directory it uses (contactDirectoryId, or null). Use this to discover the workspaceId the survey, workflow, feedback-record, response, chart and dashboard tools take, and the contactDirectoryId the contact, attribute and segment tools take. Page with meta.nextCursor.",
      inputSchema: ZMcpListWorkspacesInput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    { anyOf: ANY_PERMISSION_AT_READ },
    async (input: TMcpListWorkspacesInput, ctx) => {
      const authInfo = getMcpToolAuthInfo(ctx);
      const requestId = getMcpRequestId(authInfo);
      const response = await listV3Workspaces({
        authentication: getMcpAuthentication(authInfo),
        query: { limit: input.limit, cursor: input.cursor },
        requestId,
        instance: MCP_API_ROUTE,
      });

      return await responseToMcpToolResult(response, requestId);
    }
  );

  // ENG-3641; deprecated by the brand kit tools (ENG-7674), which own the CSS now. Both still work on the
  // workspace's default kit. `surveys:read` covers reading shared survey CSS, like any survey content. The write is
  // gated on `surveys:write`, but the scope is only the first gate: the operation still requires an
  // organization owner or manager (OAuth / session user) or Access Control write (API key) on the organization.
  registerMcpTool(
    server,
    "get_workspace_custom_css",
    {
      title: "Get workspace custom CSS",
      description:
        "Deprecated: use get_brand_kit. Reads the CSS of the workspace's default brand kit, which may be shared with other workspaces: its source (light and dark), its one recoverable previous revision, whether stored CSS is being delivered (status), and whether you may edit it (canEdit, planAllowed).",
      inputSchema: ZMcpGetWorkspaceCustomCssInput,
      outputSchema: ZMcpWorkspaceCustomCssOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    [{ permission: "surveyStyling", level: "read" }],
    async (input: TMcpGetWorkspaceCustomCssInput, ctx) => {
      const authInfo = getMcpToolAuthInfo(ctx);
      const requestId = getMcpRequestId(authInfo);
      const response = await getV3WorkspaceCustomCss({
        workspaceId: input.workspaceId,
        authentication: getMcpAuthentication(authInfo),
        requestId,
        instance: MCP_API_ROUTE,
      });

      return await responseToMcpToolResult(response, requestId);
    }
  );

  registerMcpTool(
    server,
    "patch_workspace_custom_css",
    {
      title: "Save workspace custom CSS",
      description: [
        "Deprecated: use patch_brand_kit. Saves or clears the CSS of the workspace's default brand kit, which may be shared with other workspaces: the change reaches every survey using that kit, in every workspace.",
        "`customCss` replaces both fields: `{ light, dark }` source, each a CSS string or null; null clears both.",
        "Run validate_survey with operation customCss first to preview warnings. Removed constructs come back as warnings; invalid CSS is rejected and the saved CSS is kept.",
        "Requires an organization owner or manager, or an API key with Access Control write.",
        "On Cloud, adding or editing CSS requires the `custom-css` entitlement, available on Formbricks Pro and legacy Scale. Clearing CSS works on every plan.",
        "The replaced CSS stays recoverable as `previous` until the next change.",
      ].join(" "),
      inputSchema: ZMcpPatchWorkspaceCustomCssInput,
      outputSchema: ZMcpWorkspaceCustomCssOutput,
      audit: { action: "updated", targetType: "workspace", targetIdArg: "workspaceId" },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    [{ permission: "surveyStyling", level: "write" }],
    async (input: TMcpPatchWorkspaceCustomCssInput, ctx) =>
      runMcpMutation(
        ctx,
        { action: "updated", resource: "workspace", logContext: { workspaceId: input.workspaceId } },
        ({ authentication, requestId, auditLog }) =>
          patchV3WorkspaceCustomCss({
            workspaceId: input.workspaceId,
            body: { customCss: input.customCss },
            authentication,
            requestId,
            instance: MCP_API_ROUTE,
            auditLog,
          })
      )
  );
}
