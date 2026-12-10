// Client-safe: the plan picker's rules on Billing, kept apart from PricingTable's rendering.
import type {
  TCloudBillingInterval,
  TOrganizationStripePendingChange,
} from "@formbricks/types/organizations";
import type { TCloudBillingDisplayPlan, TLegacyCloudPlan } from "./cloud-plan";
import type {
  TStripeBillingCatalogDisplay,
  TStripeBillingCatalogDisplayItem,
} from "./stripe-billing-catalog";

type TDisplayPlan = TCloudBillingDisplayPlan;

/** The plans of the current catalog this page sells. */
export type TStandardPlan = "free" | "pro";

export const STANDARD_PLAN_LEVEL: Record<TStandardPlan, number> = {
  free: 0,
  pro: 1,
};

// Where the current plan sits against the plans for sale, or null when a switch off it replaces the plan
// (old Pro, custom, unknown). Scale sits above Pro, so a move to Pro or Free waits for the period end.
export const getCurrentPlanLevel = (
  plan: TDisplayPlan,
  legacyPlan: TLegacyCloudPlan | null
): number | null => {
  if (plan === "free" || plan === "pro") return STANDARD_PLAN_LEVEL[plan];
  if (plan === "legacy" && legacyPlan === "scale") return STANDARD_PLAN_LEVEL.pro + 1;
  return null;
};

/**
 * Whether the subscription bills in another currency than a price it would move to, as the server's
 * `isSubscriptionCurrencyMismatch` reads it: an unknown currency on either side counts as the same.
 */
export const isOtherCurrency = (
  subscriptionCurrency: string | null | undefined,
  targetCurrency: string | null | undefined
): boolean =>
  !!subscriptionCurrency &&
  !!targetCurrency &&
  subscriptionCurrency.toLowerCase() !== targetCurrency.toLowerCase();

/** The currency a switch to `plan` would bill in: Free is priced monthly only, Pro per interval. */
export const getPlanTargetCurrency = (
  plan: TStandardPlan,
  interval: TCloudBillingInterval,
  catalog: TStripeBillingCatalogDisplay
): string => (plan === "free" ? catalog.free.monthly.currency : catalog.pro[interval].currency);

/**
 * Whether Pro's button starts the Pro trial rather than a purchase: only while the page offers the trial,
 * the server has not refused it, and no subscription in another currency is live (the server refuses that
 * trial, so the button is the regular upgrade from the start).
 */
export const isProTrialOffer = ({
  plan,
  proTrialOffered,
  trialRefused,
  subscriptionCurrency,
  proCurrency,
}: {
  plan: TStandardPlan;
  proTrialOffered: boolean;
  trialRefused: boolean;
  subscriptionCurrency: string | null;
  proCurrency: string;
}): boolean =>
  plan === "pro" && proTrialOffered && !trialRefused && !isOtherCurrency(subscriptionCurrency, proCurrency);

/**
 * When a switch to a plan for sale applies, as the server's `classifyCloudPlanSwitch` decides it: a higher
 * plan now, a lower one at the period end, and a switch off a plan without a level (custom, unknown) now.
 * The old Pro sits at Pro's level, but switching it to Pro replaces it now, as the server does. A
 * subscription in another currency than the target price (a legacy plan billed in EUR) is replaced now
 * whatever the direction, as `isSubscriptionCurrencyMismatch` makes the server do; an unknown currency
 * counts as matching, as it does there.
 */
export const getPlanSwitchTiming = ({
  plan,
  currentCloudPlan,
  legacyPlan,
  subscriptionCurrency = null,
  targetCurrency = null,
}: {
  plan: TStandardPlan;
  currentCloudPlan: TDisplayPlan;
  legacyPlan: TLegacyCloudPlan | null;
  subscriptionCurrency?: string | null;
  targetCurrency?: string | null;
}): "upgrade_now" | "switch_at_period_end" | "switch_plan_now" => {
  const currentLevel = getCurrentPlanLevel(currentCloudPlan, legacyPlan);
  if (isOtherCurrency(subscriptionCurrency, targetCurrency)) {
    return currentLevel !== null && STANDARD_PLAN_LEVEL[plan] > currentLevel
      ? "upgrade_now"
      : "switch_plan_now";
  }
  if (currentCloudPlan === "legacy" && legacyPlan === "pro") {
    return plan === "free" ? "switch_at_period_end" : "switch_plan_now";
  }
  if (currentLevel === null) return "switch_plan_now";
  return STANDARD_PLAN_LEVEL[plan] > currentLevel ? "upgrade_now" : "switch_at_period_end";
};

// Billing-catalog display item for the org's current plan/interval, or null for plans not in the
// standard catalog (custom/unknown). Kept out of the component to avoid a nested ternary and hold the
// component's cognitive complexity down.
export const getCurrentPlanCatalogItem = (
  billingCatalog: TStripeBillingCatalogDisplay,
  currentCloudPlan: TDisplayPlan,
  interval: TCloudBillingInterval
): TStripeBillingCatalogDisplayItem | null => {
  if (currentCloudPlan === "free") return billingCatalog.free.monthly;
  if (currentCloudPlan === "pro") return billingCatalog.pro[interval];
  return null;
};

export type TPlanLabelInput = TDisplayPlan | "hobby" | "scale";

export const getCurrentCloudPlanLabel = (
  plan: TPlanLabelInput,
  t: (key: string, options?: Record<string, string>) => string,
  legacyPlan: TLegacyCloudPlan | null = null
): string => {
  if (plan === "free" || plan === "hobby") return t("workspace.settings.billing.plan_free");
  if (plan === "pro") return t("workspace.settings.billing.plan_pro");
  if (plan === "scale") return t("workspace.settings.billing.plan_scale");
  if (plan === "legacy" && legacyPlan && legacyPlan !== "hobby") {
    return t("workspace.settings.billing.plan_legacy", {
      plan: getCurrentCloudPlanLabel(legacyPlan, t),
    });
  }
  if (plan === "custom") return t("workspace.settings.billing.plan_custom");
  return t("workspace.settings.billing.plan_unknown");
};

export const getPlanPeriodLabel = (
  plan: TStandardPlan,
  interval: TCloudBillingInterval,
  t: (key: string) => string
) => {
  if (plan === "free" || interval === "monthly") {
    return t("workspace.settings.billing.per_month");
  }

  return t("workspace.settings.billing.per_year");
};

export const getPlanChangePayload = (plan: TStandardPlan, interval: TCloudBillingInterval) =>
  plan === "free"
    ? {
        targetPlan: "free" as const,
        targetInterval: "monthly" as const,
      }
    : {
        targetPlan: plan,
        targetInterval: interval,
      };

export const getPlanChangeSuccessMessage = (
  mode: "immediate" | "scheduled" | undefined,
  t: (key: string) => string
) => {
  if (mode === "scheduled") {
    return t("workspace.settings.billing.plan_change_scheduled");
  }

  return t("workspace.settings.billing.plan_change_applied");
};

export const isCurrentPlanSelection = (
  plan: TStandardPlan,
  interval: TCloudBillingInterval,
  currentCloudPlan: TDisplayPlan,
  currentBillingInterval: TCloudBillingInterval | null
) => currentCloudPlan === plan && (plan === "free" || currentBillingInterval === interval);

export const canCancelCurrentPaidPlanAtPeriodEnd = (
  plan: TStandardPlan,
  interval: TCloudBillingInterval,
  currentCloudPlan: TDisplayPlan,
  currentBillingInterval: TCloudBillingInterval | null,
  isTrialing: boolean,
  pendingChange: TOrganizationStripePendingChange | null
) =>
  plan !== "free" &&
  // Any trial (with or without a card) selecting its current paid plan is CONVERTING to paid
  // ("Upgrade now"), never cancelling at period end — excluding only no-card trials here let a
  // card-backed "Upgrade now" click fall into cancel-at-period-end, scheduling a Hobby downgrade
  // instead of converting.
  !isTrialing &&
  pendingChange?.targetPlan !== "free" &&
  isCurrentPlanSelection(plan, interval, currentCloudPlan, currentBillingInterval);

type TSwitchAtPeriodEndInput = {
  plan: TStandardPlan;
  interval: TCloudBillingInterval;
  currentCloudPlan: TDisplayPlan;
  currentBillingInterval: TCloudBillingInterval | null;
  currentPlanLevel: number | null;
  isTrialingWithoutPayment: boolean;
  hasPaymentMethod: boolean;
  pendingChange: TOrganizationStripePendingChange | null;
};

export const isSwitchAtPeriodEndCta = ({
  plan,
  interval,
  currentCloudPlan,
  currentBillingInterval,
  currentPlanLevel,
  isTrialingWithoutPayment,
  hasPaymentMethod,
  pendingChange,
}: TSwitchAtPeriodEndInput) => {
  if (currentPlanLevel === null) {
    return false;
  }

  if (isCurrentPlanSelection(plan, interval, currentCloudPlan, currentBillingInterval)) {
    return false;
  }

  const isPendingSelection =
    pendingChange?.targetPlan === plan && (plan === "free" || pendingChange.targetInterval === interval);
  if (isPendingSelection) {
    return false;
  }

  if (!hasPaymentMethod && plan !== "free") {
    return false;
  }

  if (isTrialingWithoutPayment && plan === "free") {
    return false;
  }

  return STANDARD_PLAN_LEVEL[plan] <= currentPlanLevel;
};
