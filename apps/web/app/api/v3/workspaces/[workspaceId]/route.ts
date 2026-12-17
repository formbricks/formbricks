/**
 * GET   /api/v3/workspaces/{workspaceId} — the workspace with its Workspace default kit (workspace read).
 * PATCH /api/v3/workspaces/{workspaceId} — set `defaultBrandKitId` (workspace manage, kit usable there).
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import {
  ZV3WorkspaceParams,
  ZV3WorkspacePatchBody,
  getV3Workspace,
  patchV3Workspace,
} from "../lib/workspace-resource";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { params: ZV3WorkspaceParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    getV3Workspace({ authentication, workspaceId: parsedInput.params.workspaceId, requestId, instance }),
});

export const PATCH = withV3ApiWrapper({
  auth: "both",
  action: "updated",
  targetType: "workspace",
  schemas: { params: ZV3WorkspaceParams, query: ZV3EmptyQuery, body: ZV3WorkspacePatchBody },
  handler: async ({ authentication, parsedInput, requestId, instance, auditLog }) =>
    patchV3Workspace({
      authentication,
      workspaceId: parsedInput.params.workspaceId,
      body: parsedInput.body,
      requestId,
      instance,
      auditLog,
    }),
});
