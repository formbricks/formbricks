import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TEnterpriseLicenseFeatures } from "@/modules/ee/license-check/types/enterprise-license";
import { FEATURE_ACCESS_RULES, getFeatureAccess, getFeatureAccessMap } from "./feature-access";
import { FEATURES, type TFeature, type TFeatureAccess } from "./feature-access-types";
import { getOrganizationEntitlementsContext } from "./provider";
import type {
  TEntitlementFeature,
  TKnownEntitlementFeature,
  TOrganizationEntitlementsContext,
} from "./types";

vi.mock("server-only", () => ({}));

vi.mock("@/modules/ee/license-check/lib/license", () => ({
  getLicenseFeatures: vi.fn(),
}));

vi.mock("./provider", () => ({
  getOrganizationEntitlementsContext: vi.fn(),
}));

const mockGetContext = vi.mocked(getOrganizationEntitlementsContext);

const licenseFeatures = (
  overrides: Partial<TEnterpriseLicenseFeatures> = {}
): TEnterpriseLicenseFeatures => ({
  isMultiOrgEnabled: false,
  contacts: false,
  workspaces: 2,
  whitelabel: false,
  removeBranding: false,
  twoFactorAuth: false,
  sso: false,
  saml: false,
  spamProtection: false,
  aiSmartTools: false,
  auditLogs: false,
  accessControl: false,
  quotas: false,
  feedbackDirectories: false,
  dashboards: false,
  workflows: false,
  dataRetention: false,
  creatives: false,
  ...overrides,
});

const selfHosted = (
  overrides: Partial<TOrganizationEntitlementsContext>
): TOrganizationEntitlementsContext => ({
  organizationId: "org_1",
  source: "self_hosted_license",
  features: [],
  limits: { workspaces: null, monthlyResponses: null, monthlyWorkflowRuns: null },
  licenseActive: false,
  licenseStatus: "no-license",
  licenseFeatures: null,
  licensePlan: null,
  stripeCustomerId: null,
  subscriptionStatus: null,
  usageCycleAnchor: null,
  ...overrides,
});

// Formbricks' own Cloud instance license: it carries every flag and, like any key the license server
// does not mark Lite or Pro, no plan. On Cloud that must not make every organization a contract.
const cloudInstanceLicense = licenseFeatures({
  contacts: true,
  whitelabel: true,
  removeBranding: true,
  twoFactorAuth: true,
  sso: true,
  saml: true,
  spamProtection: true,
  aiSmartTools: true,
  auditLogs: true,
  accessControl: true,
  quotas: true,
  feedbackDirectories: true,
  dashboards: true,
  workflows: true,
  dataRetention: true,
  creatives: true,
});

const cloud = (
  features: TEntitlementFeature[],
  overrides: Partial<TOrganizationEntitlementsContext> = {}
): TOrganizationEntitlementsContext => ({
  organizationId: "org_1",
  source: "cloud_stripe",
  features,
  limits: { workspaces: 1, monthlyResponses: 1000, monthlyWorkflowRuns: null },
  licenseActive: true,
  licenseStatus: "active",
  licenseFeatures: cloudInstanceLicense,
  licensePlan: null,
  stripeCustomerId: "cus_1",
  subscriptionStatus: "active",
  usageCycleAnchor: null,
  ...overrides,
});

const proLicenseFeatures = licenseFeatures({
  contacts: true,
  removeBranding: true,
  aiSmartTools: true,
  sso: true,
  twoFactorAuth: true,
  spamProtection: true,
});

const cloudProFeatures: TKnownEntitlementFeature[] = [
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
];

type TScenario = {
  name: string;
  context: TOrganizationEntitlementsContext;
  // Everything not listed under `on` or `upsell` is expected Hidden.
  on: TFeature[];
  upsell: TFeature[];
};

// What a self-hosted instance always has today, with or without a license.
const SELF_HOSTED_ALWAYS_ON: TFeature[] = [
  "bulk-invite",
  "custom-css",
  "follow-ups",
  "custom-links-in-surveys",
  "custom-redirect-url",
];

const SCENARIOS: TScenario[] = [
  {
    name: "Community (self-hosted, no license)",
    context: selfHosted({}),
    on: SELF_HOSTED_ALWAYS_ON,
    upsell: [
      "contacts",
      "hide-branding",
      "ai-smart-tools",
      "sso",
      "two-factor",
      "spam-protection",
      "uploads-1gb",
      "brand-kits",
    ],
  },
  {
    name: "Lite license",
    context: selfHosted({
      licenseActive: true,
      licenseStatus: "active",
      licenseFeatures: licenseFeatures({ twoFactorAuth: true, spamProtection: true }),
      licensePlan: "lite",
    }),
    on: [...SELF_HOSTED_ALWAYS_ON, "two-factor", "spam-protection", "uploads-1gb", "brand-kits"],
    upsell: ["contacts", "hide-branding", "ai-smart-tools", "sso"],
  },
  {
    name: "Pro license",
    context: selfHosted({
      licenseActive: true,
      licenseStatus: "active",
      licenseFeatures: proLicenseFeatures,
      licensePlan: "pro",
    }),
    on: [
      ...SELF_HOSTED_ALWAYS_ON,
      "contacts",
      "hide-branding",
      "ai-smart-tools",
      "sso",
      "two-factor",
      "spam-protection",
      "uploads-1gb",
      "brand-kits",
    ],
    upsell: [],
  },
  {
    name: "contract key (active, no plan)",
    context: selfHosted({
      licenseActive: true,
      licenseStatus: "active",
      licenseFeatures: licenseFeatures({
        contacts: true,
        quotas: true,
        dashboards: true,
        feedbackDirectories: true,
        sso: true,
        saml: true,
        auditLogs: true,
      }),
      licensePlan: null,
    }),
    on: [
      ...SELF_HOSTED_ALWAYS_ON,
      "contacts",
      "quota-management",
      "dashboards",
      "feedback-directories",
      "topic-labeling",
      "sso",
      "saml",
      "audit-logs",
      "uploads-1gb",
      "brand-kits",
      "contract",
    ],
    upsell: [],
  },
  {
    name: "Lite key in its grace period",
    context: selfHosted({
      licenseActive: true,
      licenseStatus: "unreachable",
      licenseFeatures: licenseFeatures({ twoFactorAuth: true, spamProtection: true }),
      licensePlan: "lite",
    }),
    on: [...SELF_HOSTED_ALWAYS_ON, "two-factor", "spam-protection", "uploads-1gb", "brand-kits"],
    upsell: ["contacts", "hide-branding", "ai-smart-tools", "sso"],
  },
  {
    name: "contract key past its grace period",
    context: selfHosted({
      licenseActive: false,
      licenseStatus: "expired",
      licenseFeatures: licenseFeatures({ contacts: true, dashboards: true }),
      licensePlan: null,
    }),
    on: SELF_HOSTED_ALWAYS_ON,
    upsell: [
      "contacts",
      "hide-branding",
      "ai-smart-tools",
      "sso",
      "two-factor",
      "spam-protection",
      "uploads-1gb",
      "brand-kits",
    ],
  },
  {
    name: "Cloud Free",
    context: cloud([]),
    on: ["audit-logs", "sso", "two-factor"],
    upsell: cloudProFeatures,
  },
  {
    name: "Cloud Pro",
    context: cloud(cloudProFeatures),
    on: [...cloudProFeatures, "audit-logs", "sso", "two-factor"],
    upsell: [],
  },
  {
    name: "Cloud Pro on trial",
    context: cloud(cloudProFeatures, { subscriptionStatus: "trialing" }),
    on: [
      "contacts",
      "hide-branding",
      "ai-smart-tools",
      "custom-css",
      "spam-protection",
      "uploads-1gb",
      "brand-kits",
      "audit-logs",
      "sso",
      "two-factor",
    ],
    upsell: ["follow-ups", "custom-links-in-surveys", "custom-redirect-url", "bulk-invite"],
  },
  {
    name: "Cloud legacy plan (Scale)",
    context: cloud(
      [
        "contacts",
        "hide-branding",
        "ai-smart-tools",
        "follow-ups",
        "custom-links-in-surveys",
        "custom-redirect-url",
        "dashboards",
        "feedback-directories",
        "custom-css",
        "spam-protection",
        "bulk-invite",
        "rbac",
        "quota-management",
        "data-retention",
        "workflows",
      ],
      { limits: { workspaces: 5, monthlyResponses: 5000, monthlyWorkflowRuns: 1000 } }
    ),
    on: [
      "contacts",
      "hide-branding",
      "ai-smart-tools",
      "follow-ups",
      "custom-links-in-surveys",
      "custom-redirect-url",
      "dashboards",
      "feedback-directories",
      "custom-css",
      "spam-protection",
      "bulk-invite",
      "rbac",
      "quota-management",
      "data-retention",
      "workflows",
      "audit-logs",
      "sso",
      "two-factor",
    ],
    upsell: ["uploads-1gb", "brand-kits"],
  },
  {
    name: "Cloud contract",
    context: cloud(["contract", "contacts", "hide-branding", "workflows", "creatives"], {
      limits: { workspaces: 10, monthlyResponses: null, monthlyWorkflowRuns: null },
    }),
    on: [
      "contract",
      "contacts",
      "hide-branding",
      "workflows",
      "creatives",
      "audit-logs",
      "sso",
      "two-factor",
    ],
    upsell: [],
  },
];

const expectedAccess = (scenario: TScenario, feature: TFeature): TFeatureAccess => {
  if (scenario.on.includes(feature)) return "on";
  if (scenario.upsell.includes(feature)) return "upsell";
  return "hidden";
};

const CASES = SCENARIOS.flatMap((scenario) =>
  FEATURES.map((feature) => ({
    scenario: scenario.name,
    feature,
    context: scenario.context,
    expected: expectedAccess(scenario, feature),
  }))
);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getFeatureAccess", () => {
  test("covers the new keys in the vocabulary", () => {
    expect(FEATURES).toEqual(
      expect.arrayContaining([
        "creatives",
        "audit-logs",
        "sso",
        "saml",
        "two-factor",
        "brand-kits",
        "uploads-1gb",
        "contract",
      ])
    );
    // The licence's whitelabel flag only feeds hide-branding; it is not a feature of its own.
    expect(FEATURES).not.toContain("whitelabel");
  });

  test.each(CASES)("$scenario: $feature is $expected", async ({ context, feature, expected }) => {
    mockGetContext.mockResolvedValue(context);

    expect(await getFeatureAccess("org_1", feature)).toBe(expected);
  });
});

describe("getFeatureAccessMap", () => {
  test.each(SCENARIOS)("$name: answers every feature from one entitlements read", async (scenario) => {
    mockGetContext.mockResolvedValue(scenario.context);

    const map = await getFeatureAccessMap("org_1");

    expect(Object.keys(map).sort()).toEqual([...FEATURES].sort());
    for (const feature of FEATURES) {
      expect(map[feature]).toBe(expectedAccess(scenario, feature));
    }
    expect(mockGetContext).toHaveBeenCalledTimes(1);
    expect(mockGetContext).toHaveBeenCalledWith("org_1");
  });

  test("a self-hosted key without a plan never answers Upsell", async () => {
    mockGetContext.mockResolvedValue(
      selfHosted({ licenseActive: true, licenseStatus: "active", licenseFeatures: licenseFeatures() })
    );

    const map = await getFeatureAccessMap("org_1");

    expect(Object.values(map)).not.toContain("upsell");
  });
});

describe("FEATURE_ACCESS_RULES", () => {
  // The Workflows, Dashboards and Feedback Data pages answer not found when the feature is not On
  // (ENG-7846). That holds only while these are never for sale online, so they are On or Hidden.
  test.each(Object.keys(FEATURE_ACCESS_RULES) as (keyof typeof FEATURE_ACCESS_RULES)[])(
    "%s never sells Analyze or Act online",
    (source) => {
      const forSaleOnline: readonly TFeature[] = FEATURE_ACCESS_RULES[source].forSaleOnline;
      expect(forSaleOnline).not.toContain("workflows");
      expect(forSaleOnline).not.toContain("dashboards");
      expect(forSaleOnline).not.toContain("feedback-directories");
    }
  );
});
