import "server-only";
import { type TAuthorizationActor, can } from "@/lib/authorization";
import { getCustomCssPermission } from "@/modules/ee/license-check/lib/utils";

export const WORKSPACE_CUSTOM_CSS_PERMISSION_MESSAGE =
  "Only organization owners and managers can change workspace custom CSS. API keys need Access Control write access to the organization.";

export const CUSTOM_CSS_PLAN_REQUIRED_MESSAGE =
  "Adding or editing custom CSS requires the Scale plan. Existing custom CSS keeps applying, and you can still remove it.";

/**
 * Whether the organization's plan allows custom CSS additions and edits (ENG-2949, D15). Cloud: the
 * Scale entitlement `custom-css`. Self-hosted: every plan, no license. Removal never consults this, and
 * neither does an unrelated save that leaves the CSS untouched.
 */
export const getCustomCssPlanAllowed = async (organizationId: string): Promise<boolean> =>
  getCustomCssPermission(organizationId);

/**
 * Workspace CSS is the Workspace default kit's CSS (ADR-0065), which other workspaces may share, so writing
 * it takes what managing a kit takes (ENG-7670): organization owners and managers for a signed-in user
 * (session or OAuth), and Access Control write on the organization for an API key — a workspace grant,
 * even `manage`, is not enough.
 *
 * `organizationId` must be the workspace's own organization, resolved server-side from the workspace,
 * never taken from a request.
 */
export const canWriteWorkspaceCustomCss = async (
  actor: TAuthorizationActor | null,
  workspace: Readonly<{ workspaceId: string; organizationId: string }>
): Promise<boolean> => {
  if (!actor) {
    return false;
  }

  if (actor.type === "user") {
    return can(actor, "organization.manage", { type: "organization", id: workspace.organizationId });
  }

  return can(actor, "organization.manage_access", { type: "organization", id: workspace.organizationId });
};
