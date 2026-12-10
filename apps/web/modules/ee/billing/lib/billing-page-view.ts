// Client-safe: imports only types.
import type { TCloudBillingDisplayPlan } from "./cloud-plan";

export type TBillingPageView = {
  /** Free and Pro to choose from. */
  planPicker: boolean;
  /** Pro's button on the picker starts the 7-day trial (a card is needed only when it ends). */
  proTrial: boolean;
  /** The one Experience Suite band with "Talk to us" (product decision D4). */
  experienceSuiteBand: boolean;
  /** The module list of a contract, each module Included or Not included. */
  moduleList: boolean;
  /** Leaving a legacy plan cannot be undone: the switch warns first with what Pro lacks. */
  legacySwitchWarning: boolean;
};

const CONTRACT_VIEW: TBillingPageView = {
  planPicker: false,
  proTrial: false,
  experienceSuiteBand: false,
  moduleList: true,
  legacySwitchWarning: false,
};

/**
 * What Cloud Billing shows (ENG-7853). A contract (`featureAccess.contract === "on"`, ADR 0097) sees its
 * plan, usage and module list with no plan picker and no upsell, whatever product it is on. Everyone else
 * picks between Free and Pro under the Experience Suite band; Free starts Pro as a trial, and a legacy plan
 * is warned before it switches. A custom or unknown plan without the contract marker stays self-serve (E24).
 */
export const getBillingPageView = ({
  plan,
  isContract,
  isTrialing,
}: {
  plan: TCloudBillingDisplayPlan;
  isContract: boolean;
  isTrialing: boolean;
}): TBillingPageView => {
  if (isContract) return CONTRACT_VIEW;

  return {
    planPicker: true,
    proTrial: plan === "free" && !isTrialing,
    experienceSuiteBand: true,
    moduleList: false,
    legacySwitchWarning: plan === "legacy",
  };
};
