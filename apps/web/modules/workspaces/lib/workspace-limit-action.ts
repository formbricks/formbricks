// Client-safe: read by the workspace-limit modal.
import { type TUpsellAction, getUpsellAction } from "@/modules/upsell/lib/upsell";

/**
 * The one next step at the workspace limit. On Cloud Pro another workspace is bought on Billing
 * (ENG-7576), so the modal leads there; otherwise it upsells the plan. Only an Owner or Manager can
 * buy either, so everyone else is asked to reach one.
 */
export type TWorkspaceLimitAction = TUpsellAction | { type: "add-workspace"; href: string };

export const getWorkspaceLimitAction = ({
  organizationId,
  isFormbricksCloud,
  isOwnerOrManager,
  addWorkspaceHref,
}: {
  organizationId: string;
  isFormbricksCloud: boolean;
  isOwnerOrManager: boolean;
  addWorkspaceHref?: string;
}): TWorkspaceLimitAction => {
  const upsellAction = getUpsellAction({ organizationId, isFormbricksCloud, isOwnerOrManager });
  if (upsellAction.type === "ask-owner-or-manager" || !addWorkspaceHref) return upsellAction;
  return { type: "add-workspace", href: addWorkspaceHref };
};
