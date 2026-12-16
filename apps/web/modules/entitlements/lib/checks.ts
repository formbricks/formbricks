import "server-only";
import { CLOUD_STRIPE_FEATURE_LOOKUP_KEYS } from "@/modules/billing/lib/stripe-catalog";
import type { TEnterpriseLicenseFeatures } from "@/modules/ee/license-check/types/enterprise-license";
import { isCloudLicenseUsable } from "./cloud-license";
import type { TFeature } from "./feature-access-types";
import { getOrganizationEntitlementsContext } from "./provider";
import {
  type TEntitlementFeature,
  type TOrganizationEntitlementsContext,
  isEntitlementFeature,
} from "./types";

/**
 * The license flag each organization feature needs, one map for both ways of running: Cloud guards its
 * Stripe entitlement with it, self-hosted reads it in the feature-access map (`feature-access.ts`).
 */
export const LICENSE_GUARDED_ENTITLEMENTS = {
  "hide-branding": "removeBranding",
  "quota-management": "quotas",
  rbac: "accessControl",
  "spam-protection": "spamProtection",
  contacts: "contacts",
  "ai-smart-tools": "aiSmartTools",
  "feedback-directories": "feedbackDirectories",
  "topic-labeling": "feedbackDirectories",
  dashboards: "dashboards",
  workflows: "workflows",
  "data-retention": "dataRetention",
  creatives: "creatives",
} as const satisfies Partial<Record<TFeature, keyof TEnterpriseLicenseFeatures>>;

const getLicenseGuard = (featureLookupKey: string): keyof TEnterpriseLicenseFeatures | undefined =>
  Object.hasOwn(LICENSE_GUARDED_ENTITLEMENTS, featureLookupKey)
    ? LICENSE_GUARDED_ENTITLEMENTS[featureLookupKey as keyof typeof LICENSE_GUARDED_ENTITLEMENTS]
    : undefined;

/** Features a Cloud Pro trial does not get (abuse guard); they answer Upsell until the trial converts. */
export const TRIAL_RESTRICTED_ENTITLEMENT_KEYS = [
  CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.FOLLOW_UPS,
  CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.CUSTOM_LINKS_IN_SURVEYS,
  CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.CUSTOM_REDIRECT_URL,
  CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.BULK_INVITE,
] as const satisfies readonly TEntitlementFeature[];

const isTrialRestrictedEntitlement = (featureLookupKey: TEntitlementFeature): boolean =>
  (TRIAL_RESTRICTED_ENTITLEMENT_KEYS as readonly TEntitlementFeature[]).includes(featureLookupKey);

export const hasOrganizationEntitlement = async (
  organizationId: string,
  featureLookupKey: string
): Promise<boolean> => {
  const context = await getOrganizationEntitlementsContext(organizationId);

  if (!isEntitlementFeature(featureLookupKey)) {
    return false;
  }

  return context.features.includes(featureLookupKey);
};

/** The part of the entitlements context the plan-and-license decision reads. */
export type TEntitlementDecisionInput = Pick<
  TOrganizationEntitlementsContext,
  | "source"
  | "features"
  | "licenseActive"
  | "licenseStatus"
  | "licenseFeatures"
  | "licensePlan"
  | "subscriptionStatus"
>;

/**
 * Whether the organization's plan carries the entitlement and may use it now: not during a trial for a
 * trial-restricted key, only while the Cloud instance license is usable, and only with the matching
 * license flag when there is a license key. Pure, so the feature-access lookup shares it.
 */
export const isEntitlementIncludedWithLicenseGuard = (
  context: TEntitlementDecisionInput,
  featureLookupKey: string
): boolean => {
  if (!isEntitlementFeature(featureLookupKey)) {
    return false;
  }

  if (!context.features.includes(featureLookupKey)) {
    return false;
  }

  if (
    context.source === "cloud_stripe" &&
    context.subscriptionStatus === "trialing" &&
    isTrialRestrictedEntitlement(featureLookupKey)
  ) {
    return false;
  }

  if (!isCloudLicenseUsable(context)) {
    return false;
  }

  // Without a license key there are no license features to consult: the Stripe entitlement decides.
  if (context.licenseStatus === "no-license") {
    return true;
  }

  const mappedLicenseFeature = getLicenseGuard(featureLookupKey);
  if (!mappedLicenseFeature) {
    return true;
  }

  return !!context.licenseFeatures?.[mappedLicenseFeature];
};

export const hasOrganizationEntitlementWithLicenseGuard = async (
  organizationId: string,
  featureLookupKey: string
): Promise<boolean> => {
  const context = await getOrganizationEntitlementsContext(organizationId);
  return isEntitlementIncludedWithLicenseGuard(context, featureLookupKey);
};

export const getOrganizationEntitlementLimits = async (organizationId: string) => {
  const context = await getOrganizationEntitlementsContext(organizationId);
  return context.limits;
};
