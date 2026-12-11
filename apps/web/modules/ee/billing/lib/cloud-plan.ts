import type { TCloudBillingCatalog, TOrganizationStripeBilling } from "@formbricks/types/organizations";

/**
 * How the app reads an organization's Cloud plan (ENG-7848). Client-safe: no Stripe, no server imports.
 *
 * The synced snapshot carries `plan` and `catalog`. The app sells only Free and Pro of the current catalog;
 * any other plan is a legacy plan (GLOSSARY "Legacy plan"): it keeps its features and limits, which the
 * billing sync reads from Stripe like any plan's. Hobby reads as Free. A contract is read from the
 * `contract` feature (ADR 0104), not from here.
 */

/** The catalog the app sells. Products of any other catalog, or of none, are legacy plans. */
export const CURRENT_CLOUD_CATALOG = "Q4_26" satisfies TCloudBillingCatalog;

/** What a new organization gets on Free until the billing sync reads its entitlements from Stripe. */
export const CLOUD_FREE_PLAN_LIMITS = { workspaces: 1, monthlyResponses: 100 } as const;

/**
 * What the current Pro includes before extra workspaces and extra responses (product decision "Cloud Pro:
 * price and what it includes"). The billing sync reads the real limits from Stripe; this is for comparing a
 * legacy plan against Pro before it switches.
 */
export const CLOUD_PRO_PLAN_LIMITS = { workspaces: 1, monthlyResponses: 1000 } as const;

type TStripeSnapshot = Pick<TOrganizationStripeBilling, "plan" | "catalog" | "subscriptionStatus">;

export type TLegacyCloudPlan = "hobby" | "pro" | "scale";

const isCurrentCatalog = (stripe: TStripeSnapshot | null | undefined): boolean =>
  stripe?.catalog === CURRENT_CLOUD_CATALOG;

/** The legacy plan an organization is on, or null when it is on the current catalog, a custom deal or unknown. */
export const getLegacyCloudPlan = (stripe: TStripeSnapshot | null | undefined): TLegacyCloudPlan | null => {
  if (!stripe || isCurrentCatalog(stripe)) return null;
  const { plan } = stripe;
  return plan === "hobby" || plan === "pro" || plan === "scale" ? plan : null;
};

export const isLegacyCloudPlan = (stripe: TStripeSnapshot | null | undefined): boolean =>
  getLegacyCloudPlan(stripe) !== null;

/** Free or Pro when the organization is on that plan of the current catalog; null otherwise. */
export const getCurrentCatalogPlan = (stripe: TStripeSnapshot | null | undefined): "free" | "pro" | null => {
  if (!isCurrentCatalog(stripe)) return null;
  return stripe?.plan === "free" || stripe?.plan === "pro" ? stripe.plan : null;
};

/**
 * The plan the billing page shows as current. `legacyPlan` names the legacy plan behind it: Hobby shows as
 * Free (it reads as Free), the old Pro and Scale show as `legacy`.
 */
export type TCloudPlanDisplay =
  | { plan: "free"; legacyPlan: "hobby" | null }
  | { plan: "pro"; legacyPlan: null }
  | { plan: "legacy"; legacyPlan: "pro" | "scale" }
  | { plan: "custom" | "unknown"; legacyPlan: null };

export type TCloudBillingDisplayPlan = TCloudPlanDisplay["plan"];

export const getCloudPlanDisplay = (stripe: TStripeSnapshot | null | undefined): TCloudPlanDisplay => {
  const legacyPlan = getLegacyCloudPlan(stripe);
  if (legacyPlan === "hobby") return { plan: "free", legacyPlan };
  if (legacyPlan) return { plan: "legacy", legacyPlan };

  const currentPlan = getCurrentCatalogPlan(stripe);
  if (currentPlan) return { plan: currentPlan, legacyPlan: null };

  return { plan: stripe?.plan === "custom" ? "custom" : "unknown", legacyPlan: null };
};

/**
 * Whether the organization sees the response warnings: Free and legacy Hobby, outside a trial. Responses
 * keep coming in past the limit; the warnings only tell (product decision "Free at its 100 responses").
 */
export const hasFreeResponseWarnings = (stripe: TStripeSnapshot | null | undefined): boolean =>
  stripe?.subscriptionStatus !== "trialing" && getCloudPlanDisplay(stripe).plan === "free";

export type TResponseWarningThreshold = "80_percent" | "limit_reached";
export type TResponseWarning = { threshold: TResponseWarningThreshold; limit: number };

/** The cookie that records a response warning was shown, so the server does not render it again. */
export const getResponseWarningCookieName = (threshold: TResponseWarningThreshold): string =>
  `response_warning_shown_${threshold}`;

/**
 * The response warning due at this count, given the plan's included responses: one at 80% and one at the
 * limit, each shown once (`wasShown`). Once the limit warning was shown, the 80% one does not come back.
 */
export const getResponseWarning = (
  responseCount: number,
  includedResponses: number | null | undefined,
  wasShown: (threshold: TResponseWarningThreshold) => boolean
): TResponseWarning | null => {
  if (includedResponses == null || includedResponses <= 0) return null;

  if (responseCount >= includedResponses) {
    return wasShown("limit_reached") ? null : { threshold: "limit_reached", limit: includedResponses };
  }

  if (
    responseCount >= Math.ceil(includedResponses * 0.8) &&
    !wasShown("80_percent") &&
    !wasShown("limit_reached")
  ) {
    return { threshold: "80_percent", limit: includedResponses };
  }

  return null;
};
