import { vi } from "vitest";
import * as constants from "@/lib/constants";
import type { TEnterpriseLicenseFeatures } from "@/modules/ee/license-check/types/enterprise-license";
import { getOrganizationEntitlementsContext } from "@/modules/entitlements/lib/provider";
import type { TEntitlementFeature, TOrganizationEntitlementsContext } from "@/modules/entitlements/lib/types";
import { getLicenseFeatures } from "../license";

vi.mock("@/lib/constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/constants")>();
  return {
    ...actual,
    IS_FORMBRICKS_CLOUD: false,
    IS_RECAPTCHA_CONFIGURED: true,
    AUDIT_LOG_ENABLED: true,
  };
});

vi.mock("@formbricks/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock("server-only", () => ({}));

vi.mock("@/modules/entitlements/lib/provider", () => ({
  getOrganizationEntitlementsContext: vi.fn(),
}));

vi.mock("../license", () => ({
  getLicenseFeatures: vi.fn(),
}));

export const defaultFeatures: TEnterpriseLicenseFeatures = {
  whitelabel: false,
  workspaces: null,
  isMultiOrgEnabled: false,
  contacts: false,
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
};

export const defaultEntitlementsContext: TOrganizationEntitlementsContext = {
  organizationId: "org_1",
  source: "cloud_stripe",
  features: [],
  limits: {
    workspaces: 3,
    monthlyResponses: null,
    monthlyWorkflowRuns: null,
  },
  licenseActive: true,
  licenseStatus: "active",
  licenseFeatures: defaultFeatures,
  licensePlan: null,
  stripeCustomerId: "cus_123",
  subscriptionStatus: null,
  usageCycleAnchor: new Date(),
};

// A Cloud organization whose Stripe plan carries `features`, under a usable instance license that
// grants every flag, so only the plan decides.
export const cloudPlan = (features: TEntitlementFeature[]): TOrganizationEntitlementsContext => ({
  ...defaultEntitlementsContext,
  source: "cloud_stripe",
  features,
  licenseActive: true,
  licenseStatus: "active",
  licenseFeatures: {
    ...defaultFeatures,
    contacts: true,
    whitelabel: true,
    removeBranding: true,
    spamProtection: true,
    aiSmartTools: true,
    accessControl: true,
    quotas: true,
    feedbackDirectories: true,
    dashboards: true,
    workflows: true,
    dataRetention: true,
    creatives: true,
  },
});

// A self-hosted instance on a license key with `features` (none: Community Edition).
export const selfHostedLicense = ({
  active = true,
  features = {},
}: {
  active?: boolean;
  features?: Partial<TEnterpriseLicenseFeatures> | null;
} = {}): TOrganizationEntitlementsContext => ({
  ...defaultEntitlementsContext,
  source: "self_hosted_license",
  features: [],
  stripeCustomerId: null,
  licenseActive: active,
  licenseStatus: features === null ? "no-license" : active ? "active" : "expired",
  licenseFeatures: features === null ? null : { ...defaultFeatures, ...features },
});

export const useCloudPlan = (features: TEntitlementFeature[]) => {
  vi.mocked(constants).IS_FORMBRICKS_CLOUD = true;
  vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue(cloudPlan(features));
};

export const useSelfHostedLicense = (license?: Parameters<typeof selfHostedLicense>[0]) => {
  vi.mocked(constants).IS_FORMBRICKS_CLOUD = false;
  vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue(selfHostedLicense(license));
};

export const resetUtilsMocks = () => {
  vi.clearAllMocks();

  vi.mocked(constants).IS_FORMBRICKS_CLOUD = false;
  vi.mocked(constants).IS_RECAPTCHA_CONFIGURED = true;
  vi.mocked(constants).AUDIT_LOG_ENABLED = true;

  vi.mocked(getLicenseFeatures).mockResolvedValue(defaultFeatures);
  vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue(defaultEntitlementsContext);
};
