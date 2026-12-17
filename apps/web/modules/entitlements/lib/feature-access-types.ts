// Client-safe on purpose: client components receive the access map as a prop and type it with these.
// No imports, so nothing server-only can leak into a client bundle through this file.

/**
 * Every feature an organization can have or lack (GLOSSARY "Feature"), in the one vocabulary of
 * ADR 0103. The Stripe keys (`CLOUD_STRIPE_FEATURE_LOOKUP_KEYS`) plus the features only a license key
 * carries (`sso`, `saml`, `two-factor`, `audit-logs`). `contract` is the marker of ADR 0104: On when
 * the organization is on a contract, Hidden otherwise. Multi-org is not here: it belongs to the
 * instance, not to one organization.
 */
export const FEATURES = [
  "contacts",
  "hide-branding",
  "ai-smart-tools",
  "spam-protection",
  "follow-ups",
  "custom-links-in-surveys",
  "custom-redirect-url",
  "custom-css",
  "bulk-invite",
  "uploads-1gb",
  "brand-kits",
  "quota-management",
  "rbac",
  "feedback-directories",
  "topic-labeling",
  "dashboards",
  "workflows",
  "data-retention",
  "creatives",
  "sso",
  "saml",
  "two-factor",
  "audit-logs",
  "contract",
] as const;

export type TFeature = (typeof FEATURES)[number];

/**
 * What an organization gets for one feature (GLOSSARY "Feature access"):
 * - `on`: its plan or license includes the feature.
 * - `upsell`: not included, but for sale online for this way of running, and the organization is not a
 *   contract. Show the one offer that leads to the plan page.
 * - `hidden`: neither. Not in the navigation, and its pages are not found.
 */
export type TFeatureAccess = "on" | "upsell" | "hidden";

/** The answer for every feature of one organization, worked out once per request on the server. */
export type TFeatureAccessMap = Readonly<Record<TFeature, TFeatureAccess>>;
