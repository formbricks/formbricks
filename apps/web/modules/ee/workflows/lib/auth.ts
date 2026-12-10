import "server-only";
import { notFound, redirect } from "next/navigation";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { getBillingFallbackPath } from "@/lib/membership/navigation";
import { getIsWorkflowsEnabled } from "@/modules/ee/license-check/lib/utils";
import { getWorkspaceAuth } from "@/modules/workspaces/lib/utils";

export const getWorkflowsRouteAuth = async (workspaceId: string) => {
  const auth = await getWorkspaceAuth(workspaceId);

  if (auth.isBilling) {
    redirect(getBillingFallbackPath(auth.organization.id, IS_FORMBRICKS_CLOUD));
  }

  const hasWorkspaceAccess =
    auth.isOwner || auth.isManager || auth.hasReadAccess || auth.hasReadWriteAccess || auth.hasManageAccess;

  if (!hasWorkspaceAccess) {
    notFound();
  }

  // Workflows is never for sale online, so an organization without it has it Hidden: its pages are
  // not found, with no upgrade prompt (ADR 0098, ENG-7846). This is the guard of the Workflows route
  // layouts; the pages call it too, because they render in parallel with the layout.
  if (!(await getIsWorkflowsEnabled(auth.organization.id))) {
    notFound();
  }

  // Consumers only need these flags (plus the organization id for the display time zone, and whether
  // the viewer may open Organization settings › Directories); keep the contract narrow.
  return {
    isReadOnly: auth.isReadOnly,
    organizationId: auth.organization.id,
    isOwnerOrManager: auth.isOwner || auth.isManager,
  };
};
