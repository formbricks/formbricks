import type { TOrganizationRole } from "@formbricks/types/memberships";

type TWorkspaceRelationRowInput = {
  workspaceId: string;
  organizationId: string;
  userId: string;
  /** The caller's organization role; `null` for a user with no membership. */
  role: TOrganizationRole | null;
};

/**
 * The row `getWorkspaceWithRelations` reads (ENG-7993): the workspace with its organization and the
 * caller's membership. It is the one read the workspace layout and getWorkspaceAuth share.
 */
export const workspaceRelationRow = ({
  workspaceId,
  organizationId,
  userId,
  role,
}: TWorkspaceRelationRowInput) => ({
  id: workspaceId,
  organizationId,
  defaultBrandKit: { styling: { allowStyleOverwrite: true }, logo: null },
  organization: {
    id: organizationId,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    name: "Org",
    billing: { stripeCustomerId: null, limits: {}, usageCycleAnchor: null, stripe: null },
    isAISmartToolsEnabled: false,
    whitelabel: null,
    displayTimeZone: "Europe/Berlin",
    linkSurveyBranding: true,
    inAppSurveyBranding: true,
    memberships: role ? [{ userId, organizationId, accepted: true, role }] : [],
  },
});
