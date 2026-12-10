import type { TLicensePlan } from "@/modules/ee/license-check/types/enterprise-license";

export type TLicensePageView = {
  /** The free Lite license: offered to request, shown as the current license, or not shown. */
  liteCard: "request" | "current" | null;
  /** The Pro license: offered to buy, offering another workspace to a Pro key, or not shown. */
  proCard: "buy" | "add-workspace" | null;
  experienceSuiteBand: boolean;
  /** The module list of a contract, each module Included or Not included. */
  moduleList: boolean;
};

const CONTRACT_VIEW: TLicensePageView = {
  liteCard: null,
  proCard: null,
  experienceSuiteBand: false,
  moduleList: true,
};

/**
 * What the self-hosted License page shows for the instance's key (product decisions D4, E11): Lite
 * first and Pro beside it, then the Experience Suite band, for a self-serve key or none; the module
 * list and no offer for a contract.
 *
 * `isContract` is the lookup's answer (`featureAccess.contract === "on"`). An active key without a plan
 * also reads as a contract (ADR 0101, E16): it fails toward fewer offers, never toward showing them.
 */
export const getLicensePageView = ({
  active,
  plan,
  isContract,
}: {
  active: boolean;
  plan?: TLicensePlan;
  isContract: boolean;
}): TLicensePageView => {
  if (isContract) return CONTRACT_VIEW;

  if (!active) {
    return { liteCard: "request", proCard: "buy", experienceSuiteBand: true, moduleList: false };
  }

  switch (plan) {
    case "lite":
      return { liteCard: "current", proCard: "buy", experienceSuiteBand: true, moduleList: false };
    case "pro":
      return { liteCard: null, proCard: "add-workspace", experienceSuiteBand: true, moduleList: false };
    default:
      return CONTRACT_VIEW;
  }
};
