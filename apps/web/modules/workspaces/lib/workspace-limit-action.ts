// Client-safe: read by the workspace-limit modal; the offer is worked out by the layouts on the server.
import type { TOrganizationStripeBilling } from "@formbricks/types/organizations";
import { canBuyExtraWorkspaces, getAddWorkspaceBillingHref } from "@/modules/ee/billing/lib/workspace-add-on";
import { getLicensePageView } from "@/modules/ee/license-check/lib/license-page-view";
import type { TLicensePlan } from "@/modules/ee/license-check/types/enterprise-license";
import { PRO_LICENSE_PORTAL_URL } from "@/modules/entitlements/lib/go-links";
import { type TUpsellAction, getUpsellAction } from "@/modules/upsell/lib/upsell";

/**
 * What the organization is offered at the workspace limit:
 * - `add-workspace`: one more workspace on the plan it has. Cloud Pro buys it on Billing (ENG-7576); a
 *   self-hosted Pro key raises its number in the license's customer portal (E11).
 * - `upsell`: the plan that adds workspaces (Pro, or a Pro license).
 * - `none`: a contract, whose contract sets the number of workspaces. It never sees an offer (ADR 0071).
 *   Also Cloud while a plan change is pending: Billing locks the Workspaces card until it applies, and the
 *   plan it is already on is no upsell.
 */
export type TWorkspaceLimitOffer =
  | { type: "add-workspace"; href: string; isExternal: boolean }
  | { type: "upsell" }
  | { type: "none" };

export const getWorkspaceLimitOffer = ({
  organizationId,
  isFormbricksCloud,
  isContract,
  stripe,
  license,
}: {
  organizationId: string;
  isFormbricksCloud: boolean;
  isContract: boolean;
  stripe:
    | Pick<TOrganizationStripeBilling, "plan" | "catalog" | "subscriptionStatus" | "pendingChange">
    | null
    | undefined;
  license: { active: boolean; plan?: TLicensePlan };
}): TWorkspaceLimitOffer => {
  if (isContract) return { type: "none" };

  if (isFormbricksCloud) {
    if (stripe?.pendingChange) return { type: "none" };
    return canBuyExtraWorkspaces({ isFormbricksCloud, stripe, isContract })
      ? { type: "add-workspace", href: getAddWorkspaceBillingHref(organizationId), isExternal: false }
      : { type: "upsell" };
  }

  // The License page's Pro card decides the same thing for the same key.
  return getLicensePageView({ active: license.active, plan: license.plan, isContract }).proCard ===
    "add-workspace"
    ? { type: "add-workspace", href: PRO_LICENSE_PORTAL_URL, isExternal: true }
    : { type: "upsell" };
};

/**
 * The one next step at the workspace limit. Only an Owner or Manager can buy, so everyone else is asked
 * to reach one; a contract has no next step for anyone.
 */
export type TWorkspaceLimitAction = TUpsellAction | { type: "none" };

export const getWorkspaceLimitAction = ({
  organizationId,
  isFormbricksCloud,
  isOwnerOrManager,
  offer,
}: {
  organizationId: string;
  isFormbricksCloud: boolean;
  isOwnerOrManager: boolean;
  offer: TWorkspaceLimitOffer;
}): TWorkspaceLimitAction => {
  if (offer.type === "none") return offer;
  const upsellAction = getUpsellAction({ organizationId, isFormbricksCloud, isOwnerOrManager });
  if (upsellAction.type === "ask-owner-or-manager" || offer.type === "upsell") return upsellAction;
  return offer;
};

/**
 * Which description the workspace-limit modal shows, from the resolved action rather than the offer: a
 * member is asked to reach an owner or manager, so they get the limit, not an "add a workspace" line.
 */
export const getWorkspaceLimitDescription = (
  action: TWorkspaceLimitAction
): "add-on-billing" | "add-in-license-portal" | "limit" => {
  if (action.type !== "add-workspace") return "limit";
  return action.isExternal ? "add-in-license-portal" : "add-on-billing";
};
