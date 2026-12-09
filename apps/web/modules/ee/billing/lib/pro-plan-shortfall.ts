// Client-safe: imports only the client-safe access types.
import {
  FEATURES,
  type TFeature,
  type TFeatureAccessMap,
} from "@/modules/entitlements/lib/feature-access-types";

/**
 * Features that come with the instance's license or mark a contract (ADR 0071), not with a Cloud plan.
 * Switching plans does not change them, so they are never listed as lost.
 */
const NOT_PLAN_FEATURES = ["sso", "saml", "two-factor", "audit-logs", "contract"] as const;

/** A feature a Cloud plan carries as a Stripe key. */
export type TPlanFeature = Exclude<TFeature, (typeof NOT_PLAN_FEATURES)[number]>;

const isPlanFeature = (feature: TFeature): feature is TPlanFeature =>
  !(NOT_PLAN_FEATURES as readonly TFeature[]).includes(feature);

/** A plan's limits; `null` is unlimited. */
export type TPlanLimits = { workspaces: number | null; monthlyResponses: number | null };

/** A limit the current plan has above Pro's: `current` null is unlimited. */
export type TLimitShortfall = { current: number | null; pro: number };

export type TProPlanShortfall = {
  /** Features the current plan has and Pro lacks, in the vocabulary's order. */
  features: TPlanFeature[];
  workspaces: TLimitShortfall | null;
  monthlyResponses: TLimitShortfall | null;
};

const getLimitShortfall = (current: number | null, pro: number): TLimitShortfall | null =>
  current === null || current > pro ? { current, pro } : null;

/**
 * What a legacy plan has that the current Pro lacks (product decision "A legacy plan switching to the new
 * Pro"): the features it has On that Pro does not carry, and each limit above Pro's. The switch warns with
 * this list before it ends the legacy plan for good.
 */
export const getProPlanShortfall = ({
  featureAccess,
  proFeatures,
  currentLimits,
  proLimits,
}: {
  featureAccess: TFeatureAccessMap;
  /** What Pro carries: the lookup's Cloud `forSaleOnline` list. */
  proFeatures: readonly TFeature[];
  currentLimits: TPlanLimits;
  proLimits: { workspaces: number; monthlyResponses: number };
}): TProPlanShortfall => ({
  features: FEATURES.filter(isPlanFeature).filter(
    (feature) => featureAccess[feature] === "on" && !proFeatures.includes(feature)
  ),
  workspaces: getLimitShortfall(currentLimits.workspaces, proLimits.workspaces),
  monthlyResponses: getLimitShortfall(currentLimits.monthlyResponses, proLimits.monthlyResponses),
});

export const hasProPlanShortfall = (shortfall: TProPlanShortfall): boolean =>
  shortfall.features.length > 0 || shortfall.workspaces !== null || shortfall.monthlyResponses !== null;
