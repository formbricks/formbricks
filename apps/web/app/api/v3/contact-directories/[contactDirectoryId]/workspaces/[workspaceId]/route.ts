/**
 * /api/v3/contact-directories/{contactDirectoryId}/workspaces/{workspaceId} — link (PUT) and unlink
 * (DELETE) one workspace of a contact directory (ADR 0096). Both need Contact directories write and
 * manage on the workspace; an unknown directory or workspace, or one the caller can't reach, answers 403.
 * Unlinking only clears the link (ADR 0063), and needs `?targetedSurveys=pause|keep` while surveys of the
 * workspace target the directory.
 *
 * Thin adapters: the operations, which the MCP `link_workspace_to_contact_directory` and
 * `unlink_workspace_from_contact_directory` tools call too, own access, the rules and the audit.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import {
  ZV3ContactDirectoryWorkspaceParams,
  ZV3UnlinkContactDirectoryWorkspaceQuery,
} from "../../../lib/schemas";
import {
  linkV3ContactDirectoryWorkspace,
  unlinkV3ContactDirectoryWorkspace,
} from "../../../lib/workspace-link-operations";

export const PUT = withV3ApiWrapper({
  auth: "both",
  allowOrganizationOnlyApiKey: true,
  action: "updated",
  targetType: "contactDirectory",
  schemas: { params: ZV3ContactDirectoryWorkspaceParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    linkV3ContactDirectoryWorkspace({
      ...parsedInput.params,
      authentication,
      auditLog,
      requestId,
      instance,
    }),
});

export const DELETE = withV3ApiWrapper({
  auth: "both",
  allowOrganizationOnlyApiKey: true,
  action: "updated",
  targetType: "contactDirectory",
  schemas: { params: ZV3ContactDirectoryWorkspaceParams, query: ZV3UnlinkContactDirectoryWorkspaceQuery },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    unlinkV3ContactDirectoryWorkspace({
      ...parsedInput.params,
      query: parsedInput.query,
      authentication,
      auditLog,
      requestId,
      instance,
    }),
});
