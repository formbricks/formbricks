// Client-safe: shared by UpsellCard and UpsellInline, which render in the browser.
import type { TFeature } from "@/modules/entitlements/lib/feature-access-types";
import { getOrganizationBillingPath } from "@/modules/settings/lib/routes";

/**
 * The one next step an upsell offers (GLOSSARY "Upsell"): its plan page, in the app. Billing on
 * Cloud ("Upgrade to Pro"), the License page on a self-hosted instance ("Get a Pro license", also
 * where the free Lite license would do: the License page explains Lite). A member who is not an
 * Owner or Manager cannot buy, so they get no button, only a line asking an owner or manager.
 */
export type TUpsellAction =
  | { type: "upgrade-to-pro"; href: string }
  | { type: "get-pro-license"; href: string }
  | { type: "ask-owner-or-manager" }
  // Only at the workspace limit: one more workspace on the plan the organization has (ENG-7576, E11).
  | { type: "add-workspace"; href: string; isExternal: boolean };

/**
 * What an upsell is reported as in analytics: a feature of the access map, or the workspace limit, which
 * is a limit and not a feature.
 */
export type TUpsellFeature = TFeature | "workspaces";

export const getUpsellAction = ({
  organizationId,
  isFormbricksCloud,
  isOwnerOrManager,
}: {
  organizationId: string;
  isFormbricksCloud: boolean;
  isOwnerOrManager: boolean;
}): TUpsellAction => {
  if (!isOwnerOrManager) return { type: "ask-owner-or-manager" };
  const href = getOrganizationBillingPath(organizationId, isFormbricksCloud);
  return isFormbricksCloud ? { type: "upgrade-to-pro", href } : { type: "get-pro-license", href };
};

/**
 * What UpsellCard's optional explainer shows. It plays once when the card is scrolled into view and
 * rests on its final frame; with reduced motion on it shows the final frame straight away.
 */
export type TExplainerPlayback = "waiting" | "playing" | "final-frame";

export const getExplainerPlayback = ({
  prefersReducedMotion,
  hasEnteredView,
}: {
  prefersReducedMotion: boolean;
  hasEnteredView: boolean;
}): TExplainerPlayback => {
  if (prefersReducedMotion) return "final-frame";
  return hasEnteredView ? "playing" : "waiting";
};
