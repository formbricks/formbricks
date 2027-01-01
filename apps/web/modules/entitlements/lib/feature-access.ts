import "server-only";
import { cache as reactCache } from "react";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { CLOUD_STRIPE_FEATURE_LOOKUP_KEYS } from "@/modules/billing/lib/stripe-catalog";
import { getLicenseFeatures } from "@/modules/ee/license-check/lib/license";
import type { TEnterpriseLicenseFeatures } from "@/modules/ee/license-check/types/enterprise-license";
import {
  LICENSE_GUARDED_ENTITLEMENTS,
  type TEntitlementDecisionInput,
  isEntitlementIncludedWithLicenseGuard,
} from "./checks";
import { FEATURES, type TFeature, type TFeatureAccess, type TFeatureAccessMap } from "./feature-access-types";
import { getOrganizationEntitlementsContext } from "./provider";
import type { TEntitlementSource } from "./types";

// Feature access (ADR 0103): one lookup answers On, Upsell or Hidden for an organization and a feature.
//
//   On      the Cloud plan or the self-hosted license includes the feature (or a fixed entry below
//           turns it on for this way of running).
//   Upsell  not On, the feature is for sale online for this way of running, and the organization is
//           not a contract (ADR 0104).
//   Hidden  everything else.
//
// Server code reads one answer with `getFeatureAccess`, or the whole map with `getFeatureAccessMap`
// (request-cached) and hands the map to layouts and client components as a prop.

export type { TFeature, TFeatureAccess, TFeatureAccessMap } from "./feature-access-types";
export { FEATURES } from "./feature-access-types";

// The features a Cloud plan carries as Stripe keys. Typed as features, so a new Stripe key fails to
// compile until it is added to FEATURES.
const STRIPE_FEATURES: readonly TFeature[] = Object.values(CLOUD_STRIPE_FEATURE_LOOKUP_KEYS);

type TFeatureAccessRules = {
  /** What a self-serve organization can buy online: answers Upsell when not On. */
  forSaleOnline: readonly TFeature[];
  /** Hard-coded On for this way of running, whatever the plan or license says (E20). */
  alwaysOn: readonly TFeature[];
  /** Hard-coded off for this way of running, whatever the plan or license says (E20). */
  neverOn: readonly TFeature[];
};

/**
 * What is for sale online, and the fixed entries, per way of running (E1, E20). Kept in code: nothing
 * is stored or set in the app.
 *
 * Cloud sells the Q4_26 Pro plan (ENG-7577). Self-hosted sells the free Lite license and the Pro
 * license; an upsell there always reads "Get a Pro license". The fixed entries are today's hard-coded
 * behaviour: audit logs are Formbricks' own trail on Cloud, SAML is never offered on Cloud, and a
 * self-hosted instance has bulk invite, custom CSS, follow-ups and external URLs without a license.
 */
export const FEATURE_ACCESS_RULES = {
  cloud_stripe: {
    forSaleOnline: [
      "contacts",
      "hide-branding",
      "ai-smart-tools",
      "follow-ups",
      "custom-links-in-surveys",
      "custom-redirect-url",
      "custom-css",
      "spam-protection",
      "bulk-invite",
      "uploads-1gb",
      "brand-kits",
    ],
    alwaysOn: ["audit-logs"],
    neverOn: ["saml"],
  },
  self_hosted_license: {
    forSaleOnline: [
      "contacts",
      "hide-branding",
      "ai-smart-tools",
      "sso",
      "two-factor",
      "spam-protection",
      "uploads-1gb",
      "brand-kits",
    ],
    alwaysOn: ["bulk-invite", "custom-css", "follow-ups", "custom-links-in-surveys", "custom-redirect-url"],
    neverOn: [],
  },
} as const satisfies Record<TEntitlementSource, TFeatureAccessRules>;

/**
 * Features read from the license key's flags rather than the Stripe plan. The organization features come
 * from the one map Cloud reads too (`LICENSE_GUARDED_ENTITLEMENTS`); the instance features are added here,
 * and SAML needs SSO as well.
 */
const LICENSE_FLAGS: Partial<Record<TFeature, (features: TEnterpriseLicenseFeatures) => boolean>> = {
  ...Object.fromEntries(
    Object.entries(LICENSE_GUARDED_ENTITLEMENTS).map(([feature, flag]) => [
      feature,
      (features: TEnterpriseLicenseFeatures) => features[flag],
    ])
  ),
  sso: (features) => features.sso,
  saml: (features) => features.sso && features.saml,
  "two-factor": (features) => features.twoFactorAuth,
  "audit-logs": (features) => features.auditLogs,
};

/** Features of the instance's license, not of one organization's plan: Stripe plans do not carry them. */
export type TInstanceLicenseFeature = "sso" | "saml" | "two-factor" | "audit-logs";

const hasLicenseFlag = (input: TEntitlementDecisionInput, feature: TFeature): boolean => {
  const flag = LICENSE_FLAGS[feature];
  if (!input.licenseActive || !input.licenseFeatures || !flag) return false;
  // The previous license result comes back from the cache unparsed, so an entry written before a flag
  // existed lacks it.
  // oxlint-disable-next-line typescript/no-unnecessary-type-conversion -- cached license features are not parsed
  return !!flag(input.licenseFeatures);
};

/**
 * ADR 0104. Self-hosted: an active key (grace period included) the license server did not mark `lite`
 * or `pro`. Cloud: the plan carries the `contract` feature; the instance license's plan does not count.
 */
const isContract = (input: TEntitlementDecisionInput): boolean => {
  if (input.source === "cloud_stripe") return input.features.includes("contract");
  return input.licenseActive && input.licensePlan === null;
};

/**
 * A fixed entry of the rules for this way of running: true for `alwaysOn`, false for `neverOn`,
 * `undefined` when the plan or license decides.
 */
const getFixedEntry = (source: TEntitlementSource, feature: TFeature): boolean | undefined => {
  const rules: TFeatureAccessRules = FEATURE_ACCESS_RULES[source];
  if (rules.alwaysOn.includes(feature)) return true;
  if (rules.neverOn.includes(feature)) return false;
  return undefined;
};

const isIncluded = (input: TEntitlementDecisionInput, feature: TFeature): boolean => {
  const fixedEntry = getFixedEntry(input.source, feature);
  if (fixedEntry !== undefined) return fixedEntry;
  if (feature === "contract") return isContract(input);
  // Topic labeling is an add-on to Feedback Datasets, never a standalone feature.
  if (feature === "topic-labeling" && !isIncluded(input, "feedback-directories")) return false;

  if (input.source === "cloud_stripe") {
    // The plan decides its Stripe keys; the rest (sso, two-factor) come with the instance license.
    if (STRIPE_FEATURES.includes(feature)) return isEntitlementIncludedWithLicenseGuard(input, feature);
    return hasLicenseFlag(input, feature);
  }

  // Self-hosted: there is no license flag for these; any active key has them (Lite, Pro, contract).
  if (feature === "uploads-1gb" || feature === "brand-kits") return input.licenseActive;
  return hasLicenseFlag(input, feature);
};

export const resolveFeatureAccess = (input: TEntitlementDecisionInput, feature: TFeature): TFeatureAccess => {
  if (isIncluded(input, feature)) return "on";
  if (isContract(input)) return "hidden";
  const rules: TFeatureAccessRules = FEATURE_ACCESS_RULES[input.source];
  return rules.forSaleOnline.includes(feature) ? "upsell" : "hidden";
};

const resolveFeatureAccessMap = (input: TEntitlementDecisionInput): TFeatureAccessMap =>
  Object.fromEntries(FEATURES.map((feature) => [feature, resolveFeatureAccess(input, feature)])) as Record<
    TFeature,
    TFeatureAccess
  >;

/** On, Upsell or Hidden for one feature of an organization. */
export const getFeatureAccess = async (organizationId: string, feature: TFeature): Promise<TFeatureAccess> =>
  resolveFeatureAccess(await getOrganizationEntitlementsContext(organizationId), feature);

/**
 * The answer for every feature of an organization, worked out once per request (E22). Server
 * components read it here and pass it down as a prop, e.g.
 * `const featureAccess = await getFeatureAccessMap(organization.id);`.
 */
export const getFeatureAccessMap = reactCache(
  async (organizationId: string): Promise<TFeatureAccessMap> =>
    resolveFeatureAccessMap(await getOrganizationEntitlementsContext(organizationId))
);

/** Whether a feature is On for an organization: the plan or license includes it. */
export const isFeatureOn = async (organizationId: string, feature: TFeature): Promise<boolean> =>
  (await getFeatureAccess(organizationId, feature)) === "on";

/**
 * Whether the instance's license turns on a feature that is not tied to one organization (sign-in and
 * audit logging run before or outside an organization). Same rules as the lookup; a fixed entry for
 * this way of running answers without reading the license.
 */
export const isInstanceLicenseFeatureOn = async (feature: TInstanceLicenseFeature): Promise<boolean> => {
  const source: TEntitlementSource = IS_FORMBRICKS_CLOUD ? "cloud_stripe" : "self_hosted_license";
  // Answered before reading the license, so a fixed entry never waits on the license server.
  const fixedEntry = getFixedEntry(source, feature);
  if (fixedEntry !== undefined) return fixedEntry;

  const licenseFeatures = await getLicenseFeatures();
  return isIncluded(
    {
      source,
      features: [],
      licenseActive: licenseFeatures !== null,
      licenseStatus: licenseFeatures ? "active" : "no-license",
      licenseFeatures,
      // Only On is read here, which no plan changes.
      licensePlan: null,
      subscriptionStatus: null,
    },
    feature
  );
};
