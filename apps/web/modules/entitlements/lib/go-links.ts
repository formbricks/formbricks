// Client-safe: plain constants and a type-only import. Every outbound link of a plan page goes through a
// `formbricks.com/go/*` redirect, so a target (a Stripe Checkout link, the customer portal, a form) can
// move without an app release. The app never shows a price; the pages behind these links do.
import type { TModuleListModule } from "./module-list";

const GO_BASE_URL = "https://formbricks.com/go";

/** Stripe Checkout for the self-hosted Pro license. The key arrives by email. */
export const PRO_LICENSE_CHECKOUT_URL = `${GO_BASE_URL}/pro-license`;

/**
 * The Stripe customer portal of a Pro license, where the customer raises the number of workspaces on
 * the existing subscription (E11).
 */
export const PRO_LICENSE_PORTAL_URL = `${GO_BASE_URL}/pro-license-portal`;

/** The request form for the free self-hosted Lite license. */
export const LITE_LICENSE_REQUEST_URL = `${GO_BASE_URL}/lite-license`;

/** "Talk to us" in the Experience Suite band. */
export const EXPERIENCE_SUITE_CONTACT_URL = `${GO_BASE_URL}/experience-suite`;

export type TDeployment = "cloud" | "self-hosted";

/** The request form for a module a contract lacks, prefilled with the module and the way of running. */
export const getRequestFeatureUrl = ({
  module,
  deployment,
}: {
  module: TModuleListModule;
  deployment: TDeployment;
}): string => {
  const url = new URL(`${GO_BASE_URL}/request-feature`);
  url.searchParams.set("type", deployment);
  url.searchParams.set("feature", module);
  return url.toString();
};
