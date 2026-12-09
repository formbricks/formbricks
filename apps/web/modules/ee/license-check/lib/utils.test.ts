import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import * as constants from "@/lib/constants";
import { CLOUD_STRIPE_FEATURE_LOOKUP_KEYS } from "@/modules/billing/lib/stripe-catalog";
import type { TEnterpriseLicenseFeatures } from "@/modules/ee/license-check/types/enterprise-license";
import { getOrganizationEntitlementsContext } from "@/modules/entitlements/lib/provider";
import type { TEntitlementFeature, TOrganizationEntitlementsContext } from "@/modules/entitlements/lib/types";
import { getLicenseFeatures } from "./license";
import {
  getAccessControlPermission,
  getBiggerUploadFileSizePermission,
  getBulkInvitePermission,
  getCustomCssPermission,
  getIsAISmartToolsEnabled,
  getIsAuditLogsEnabled,
  getIsContactsEnabled,
  getIsCreativesEnabled,
  getIsDashboardViewerRoleEnabled,
  getIsDashboardsEnabled,
  getIsDataRetentionEnabled,
  getIsFeedbackDirectoriesEnabled,
  getIsMultiOrgEnabled,
  getIsQuotasEnabled,
  getIsSamlSsoEnabled,
  getIsSpamProtectionEnabled,
  getIsSsoEnabled,
  getIsTwoFactorAuthEnabled,
  getIsWorkflowsEnabled,
  getMultipleBrandKitsPermission,
  getOrganizationWorkspacesLimit,
  getRemoveBrandingPermission,
  getWhiteLabelPermission,
} from "./utils";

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

vi.mock("./license", () => ({
  getLicenseFeatures: vi.fn(),
}));

const defaultFeatures: TEnterpriseLicenseFeatures = {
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

const defaultEntitlementsContext: TOrganizationEntitlementsContext = {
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
const cloudPlan = (features: TEntitlementFeature[]): TOrganizationEntitlementsContext => ({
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
const selfHostedLicense = ({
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

const useCloudPlan = (features: TEntitlementFeature[]) => {
  vi.mocked(constants).IS_FORMBRICKS_CLOUD = true;
  vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue(cloudPlan(features));
};

const useSelfHostedLicense = (license?: Parameters<typeof selfHostedLicense>[0]) => {
  vi.mocked(constants).IS_FORMBRICKS_CLOUD = false;
  vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue(selfHostedLicense(license));
};

describe("License Utils", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(constants).IS_FORMBRICKS_CLOUD = false;
    vi.mocked(constants).IS_RECAPTCHA_CONFIGURED = true;
    vi.mocked(constants).AUDIT_LOG_ENABLED = true;

    vi.mocked(getLicenseFeatures).mockResolvedValue(defaultFeatures);
    vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue(defaultEntitlementsContext);
  });

  describe("branding permissions", () => {
    test("returns self-hosted remove-branding permission from active license feature", async () => {
      useSelfHostedLicense({ features: { removeBranding: true } });

      expect(await getRemoveBrandingPermission("org_1")).toBe(true);
    });

    test("does not read remove-branding from the whitelabel flag on self-hosted", async () => {
      useSelfHostedLicense({ features: { whitelabel: true } });

      expect(await getRemoveBrandingPermission("org_1")).toBe(false);
    });

    test("returns self-hosted whitelabel permission from active license feature", async () => {
      useSelfHostedLicense({ features: { whitelabel: true } });

      expect(await getWhiteLabelPermission("org_1")).toBe(true);
    });

    test("does not read whitelabel from the remove-branding flag on self-hosted", async () => {
      useSelfHostedLicense({ features: { removeBranding: true } });

      expect(await getWhiteLabelPermission("org_1")).toBe(false);
    });

    test("uses cloud hide-branding entitlement for remove-branding", async () => {
      useCloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.HIDE_BRANDING]);
      expect(await getRemoveBrandingPermission("org_1")).toBe(true);

      useCloudPlan([]);
      expect(await getRemoveBrandingPermission("org_1")).toBe(false);
    });

    // E19: Cloud reads the plan's own `whitelabel` key, with no alias from hide-branding.
    test("uses the cloud whitelabel entitlement for whitelabel", async () => {
      useCloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.WHITELABEL]);
      expect(await getWhiteLabelPermission("org_1")).toBe(true);

      useCloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.HIDE_BRANDING]);
      expect(await getWhiteLabelPermission("org_1")).toBe(false);
    });
  });

  describe("getBulkInvitePermission", () => {
    test("returns true on self-hosted without a license", async () => {
      useSelfHostedLicense({ active: false, features: null });

      expect(await getBulkInvitePermission("org_1")).toBe(true);
    });

    test("uses the cloud bulk-invite entitlement when entitled", async () => {
      useCloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.BULK_INVITE]);

      expect(await getBulkInvitePermission("org_1")).toBe(true);
    });

    test("returns false on cloud when the bulk-invite entitlement is missing", async () => {
      useCloudPlan([]);

      expect(await getBulkInvitePermission("org_1")).toBe(false);
    });

    test("returns false on cloud during a trial, which does not get bulk invite", async () => {
      vi.mocked(constants).IS_FORMBRICKS_CLOUD = true;
      vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue({
        ...cloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.BULK_INVITE]),
        subscriptionStatus: "trialing",
      });

      expect(await getBulkInvitePermission("org_1")).toBe(false);
    });
  });

  describe("getCustomCssPermission", () => {
    test("returns true on self-hosted on every plan, without a license", async () => {
      useSelfHostedLicense({ active: false, features: null });

      expect(await getCustomCssPermission("org_1")).toBe(true);
    });

    test("uses the cloud custom-css entitlement", async () => {
      useCloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.CUSTOM_CSS]);

      expect(await getCustomCssPermission("org_1")).toBe(true);
    });

    test("returns false on cloud without the custom-css entitlement", async () => {
      useCloudPlan([]);

      expect(await getCustomCssPermission("org_1")).toBe(false);
    });
  });

  describe("getMultipleBrandKitsPermission", () => {
    test("needs an active Enterprise licence on self-hosted", async () => {
      useSelfHostedLicense({ active: true });
      await expect(getMultipleBrandKitsPermission("org_1")).resolves.toBe(true);

      useSelfHostedLicense({ active: false, features: null });
      await expect(getMultipleBrandKitsPermission("org_1")).resolves.toBe(false);
    });

    // E19: Cloud reads the plan's own `brand-kits` key, no longer `custom-css`.
    test("uses the cloud brand-kits entitlement, not custom-css", async () => {
      useCloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.BRAND_KITS]);
      await expect(getMultipleBrandKitsPermission("org_1")).resolves.toBe(true);

      useCloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.CUSTOM_CSS]);
      await expect(getMultipleBrandKitsPermission("org_1")).resolves.toBe(false);
    });
  });

  describe("custom plan guarded permissions", () => {
    test("uses cloud RBAC entitlement for access control", async () => {
      useCloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.RBAC]);
      expect(await getAccessControlPermission("org_1")).toBe(true);

      useCloudPlan([]);
      expect(await getAccessControlPermission("org_1")).toBe(false);
    });

    test("uses cloud quota entitlement", async () => {
      useCloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.QUOTA_MANAGEMENT]);
      expect(await getIsQuotasEnabled("org_1")).toBe(true);

      useCloudPlan([]);
      expect(await getIsQuotasEnabled("org_1")).toBe(false);
    });

    test("needs the instance license flag on cloud too, when there is a license", async () => {
      vi.mocked(constants).IS_FORMBRICKS_CLOUD = true;
      const plan = cloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.QUOTA_MANAGEMENT]);
      vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue({
        ...plan,
        licenseFeatures: { ...defaultFeatures, quotas: false },
      });

      expect(await getIsQuotasEnabled("org_1")).toBe(false);
    });

    test("returns self-hosted custom feature from license", async () => {
      useSelfHostedLicense({ features: { accessControl: true, quotas: true } });

      const [access, quotas] = await Promise.all([
        getAccessControlPermission("org_1"),
        getIsQuotasEnabled("org_1"),
      ]);

      expect(access).toBe(true);
      expect(quotas).toBe(true);
    });

    test("uses cloud AI smart tools entitlement", async () => {
      useCloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.AI_SMART_TOOLS]);
      expect(await getIsAISmartToolsEnabled("org_1")).toBe(true);

      useCloudPlan([]);
      expect(await getIsAISmartToolsEnabled("org_1")).toBe(false);
    });

    test("returns self-hosted AI smart tools from license", async () => {
      useSelfHostedLicense({ features: { aiSmartTools: true } });

      expect(await getIsAISmartToolsEnabled("org_1")).toBe(true);
    });

    test("returns false for self-hosted AI smart tools when not enabled", async () => {
      useSelfHostedLicense({ features: { aiSmartTools: false } });

      expect(await getIsAISmartToolsEnabled("org_1")).toBe(false);
    });

    test("uses cloud feedback record directories entitlement", async () => {
      useCloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.FEEDBACK_DIRECTORIES]);
      expect(await getIsFeedbackDirectoriesEnabled("org_1")).toBe(true);

      useCloudPlan([]);
      expect(await getIsFeedbackDirectoriesEnabled("org_1")).toBe(false);
    });

    test("uses cloud dashboards entitlement", async () => {
      useCloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.DASHBOARDS]);
      expect(await getIsDashboardsEnabled("org_1")).toBe(true);

      useCloudPlan([]);
      expect(await getIsDashboardsEnabled("org_1")).toBe(false);
    });

    test("uses cloud workflows entitlement", async () => {
      useCloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.WORKFLOWS]);
      expect(await getIsWorkflowsEnabled("org_1")).toBe(true);

      useCloudPlan([]);
      expect(await getIsWorkflowsEnabled("org_1")).toBe(false);
    });

    test("returns self-hosted FRD / dashboards / workflows from license", async () => {
      useSelfHostedLicense({ features: { feedbackDirectories: true, dashboards: true, workflows: true } });

      const [frd, dashboards, workflows] = await Promise.all([
        getIsFeedbackDirectoriesEnabled("org_1"),
        getIsDashboardsEnabled("org_1"),
        getIsWorkflowsEnabled("org_1"),
      ]);

      expect(frd).toBe(true);
      expect(dashboards).toBe(true);
      expect(workflows).toBe(true);
    });

    test.each([
      [true, true, true],
      [true, false, false],
      [false, true, false],
      [false, false, false],
    ])(
      "offers the Dashboard viewer role only with Access Control (%s) and Dashboards (%s) both entitled",
      async (accessControl, dashboards, expected) => {
        useSelfHostedLicense({ features: { accessControl, dashboards } });

        await expect(getIsDashboardViewerRoleEnabled("org_1")).resolves.toBe(expected);
      }
    );

    test("returns false for self-hosted FRD / dashboards / workflows when not enabled", async () => {
      useSelfHostedLicense({ features: {} });

      const [frd, dashboards, workflows] = await Promise.all([
        getIsFeedbackDirectoriesEnabled("org_1"),
        getIsDashboardsEnabled("org_1"),
        getIsWorkflowsEnabled("org_1"),
      ]);

      expect(frd).toBe(false);
      expect(dashboards).toBe(false);
      expect(workflows).toBe(false);
    });

    test("uses the cloud data retention entitlement", async () => {
      useCloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.DATA_RETENTION]);
      expect(await getIsDataRetentionEnabled("org_1")).toBe(true);

      useCloudPlan([]);
      expect(await getIsDataRetentionEnabled("org_1")).toBe(false);
    });

    test("returns self-hosted data retention from the license", async () => {
      useSelfHostedLicense({ features: { dataRetention: true } });

      expect(await getIsDataRetentionEnabled("org_1")).toBe(true);
    });

    test("returns false for self-hosted data retention when the license doesn't grant it", async () => {
      useSelfHostedLicense({ features: {} });

      expect(await getIsDataRetentionEnabled("org_1")).toBe(false);
    });

    test("returns false for self-hosted data retention when the license is inactive", async () => {
      useSelfHostedLicense({ active: false, features: { dataRetention: true } });

      expect(await getIsDataRetentionEnabled("org_1")).toBe(false);
    });

    test("keeps self-hosted license features through the grace period", async () => {
      vi.mocked(constants).IS_FORMBRICKS_CLOUD = false;
      vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue({
        ...selfHostedLicense({ features: { contacts: true } }),
        licenseStatus: "unreachable",
      });

      expect(await getIsContactsEnabled("org_1")).toBe(true);
    });
  });

  describe("getBiggerUploadFileSizePermission", () => {
    // Same grace-window split as the workspace limit below: the cached license stays active for the
    // window while the status already reports how the live check went, so "active" is the ordinary
    // case and the two others are a licensed instance mid-grace.
    test.each(["active", "unreachable", "expired"] as const)(
      "keeps the bigger upload size for self-hosted while the license is active and the status is %s",
      async (licenseStatus) => {
        vi.mocked(constants).IS_FORMBRICKS_CLOUD = false;
        vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue({
          ...defaultEntitlementsContext,
          source: "self_hosted_license",
          licenseActive: true,
          licenseStatus,
        });

        const result = await getBiggerUploadFileSizePermission("org_1");

        expect(result).toBe(true);
      }
    );

    test("returns false for self-hosted once the license is no longer active", async () => {
      vi.mocked(constants).IS_FORMBRICKS_CLOUD = false;
      vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue({
        ...defaultEntitlementsContext,
        source: "self_hosted_license",
        // Past the grace window the provider resolves the license as inactive, and the standard
        // upload cap applies again.
        licenseActive: false,
        licenseStatus: "expired",
      });

      const result = await getBiggerUploadFileSizePermission("org_1");

      expect(result).toBe(false);
    });

    // E12: Cloud reads the plan's own `uploads-1gb` key; the number of workspaces no longer matters.
    test("is on on cloud for a one-workspace plan that carries uploads-1gb", async () => {
      vi.mocked(constants).IS_FORMBRICKS_CLOUD = true;
      vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue({
        ...cloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.UPLOADS_1GB]),
        limits: { ...defaultEntitlementsContext.limits, workspaces: 1 },
      });

      expect(await getBiggerUploadFileSizePermission("org_1")).toBe(true);
    });

    test("is off on cloud for a plan without uploads-1gb, however many workspaces it has", async () => {
      vi.mocked(constants).IS_FORMBRICKS_CLOUD = true;
      vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue({
        ...cloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.CUSTOM_CSS]),
        limits: { ...defaultEntitlementsContext.limits, workspaces: null },
      });

      expect(await getBiggerUploadFileSizePermission("org_1")).toBe(false);
    });

    // ENG-7563: a failed license refresh must not shrink paid uploads while the license is in grace.
    test.each([
      { licenseActive: true, expected: true },
      { licenseActive: false, expected: false },
    ])(
      "on cloud with the license server unreachable and licenseActive $licenseActive returns $expected",
      async ({ licenseActive, expected }) => {
        vi.mocked(constants).IS_FORMBRICKS_CLOUD = true;
        vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue({
          ...cloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.UPLOADS_1GB]),
          licenseActive,
          licenseStatus: "unreachable",
        });

        expect(await getBiggerUploadFileSizePermission("org_1")).toBe(expected);
      }
    );

    test("returns false on cloud when license status is not usable", async () => {
      vi.mocked(constants).IS_FORMBRICKS_CLOUD = true;
      vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue({
        ...cloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.UPLOADS_1GB]),
        licenseActive: false,
        licenseStatus: "expired",
      });

      const result = await getBiggerUploadFileSizePermission("org_1");

      expect(result).toBe(false);
    });
  });

  describe("flag-only permissions", () => {
    test("returns multi-org, 2fa and sso from license features", async () => {
      vi.mocked(getLicenseFeatures).mockResolvedValue({
        ...defaultFeatures,
        isMultiOrgEnabled: true,
        twoFactorAuth: true,
        sso: true,
      });

      const [multiOrg, twoFactor, sso] = await Promise.all([
        getIsMultiOrgEnabled(),
        getIsTwoFactorAuthEnabled(),
        getIsSsoEnabled(),
      ]);

      expect(multiOrg).toBe(true);
      expect(twoFactor).toBe(true);
      expect(sso).toBe(true);
    });

    test("reads 2fa and sso from the instance license on cloud too", async () => {
      vi.mocked(constants).IS_FORMBRICKS_CLOUD = true;
      vi.mocked(getLicenseFeatures).mockResolvedValue({ ...defaultFeatures, twoFactorAuth: true, sso: true });

      expect(await getIsTwoFactorAuthEnabled()).toBe(true);
      expect(await getIsSsoEnabled()).toBe(true);
    });

    test("returns contacts from the organization's license, not the instance flag alone", async () => {
      vi.mocked(getLicenseFeatures).mockResolvedValue({ ...defaultFeatures, contacts: true });
      useSelfHostedLicense({ features: { contacts: false } });

      expect(await getIsContactsEnabled("org_1")).toBe(false);

      useSelfHostedLicense({ features: { contacts: true } });

      expect(await getIsContactsEnabled("org_1")).toBe(true);
    });

    test("returns false when features are unavailable", async () => {
      vi.mocked(getLicenseFeatures).mockResolvedValue(null);
      useSelfHostedLicense({ active: false, features: null });

      const [multiOrg, contacts, twoFactor, sso] = await Promise.all([
        getIsMultiOrgEnabled(),
        getIsContactsEnabled("org_1"),
        getIsTwoFactorAuthEnabled(),
        getIsSsoEnabled(),
      ]);

      expect(multiOrg).toBe(false);
      expect(contacts).toBe(false);
      expect(twoFactor).toBe(false);
      expect(sso).toBe(false);
    });
  });

  describe("getIsSamlSsoEnabled", () => {
    test("returns false on cloud, even with a license that includes SAML", async () => {
      vi.mocked(constants).IS_FORMBRICKS_CLOUD = true;
      vi.mocked(getLicenseFeatures).mockResolvedValue({ ...defaultFeatures, sso: true, saml: true });

      const result = await getIsSamlSsoEnabled();

      expect(result).toBe(false);
    });

    test("returns true when both sso and saml features are enabled in self-hosted", async () => {
      vi.mocked(constants).IS_FORMBRICKS_CLOUD = false;
      vi.mocked(getLicenseFeatures).mockResolvedValue({
        ...defaultFeatures,
        sso: true,
        saml: true,
      });

      const result = await getIsSamlSsoEnabled();

      expect(result).toBe(true);
    });

    test("returns false in self-hosted when saml comes without sso", async () => {
      vi.mocked(getLicenseFeatures).mockResolvedValue({ ...defaultFeatures, sso: false, saml: true });

      expect(await getIsSamlSsoEnabled()).toBe(false);
    });
  });

  describe("getIsCreativesEnabled", () => {
    // A Cloud plan with the `creatives` key can use Creatives (ENG-7847); the hard-coded off is gone.
    test("is on on Cloud for a plan that carries creatives", async () => {
      useCloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.CREATIVES]);

      expect(await getIsCreativesEnabled("org_1")).toBe(true);
    });

    test("is off on Cloud for a plan without creatives", async () => {
      useCloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.CUSTOM_CSS]);

      expect(await getIsCreativesEnabled("org_1")).toBe(false);
    });

    test("is off without a licence", async () => {
      useSelfHostedLicense({ active: false, features: null });

      expect(await getIsCreativesEnabled("org_1")).toBe(false);
    });

    test("is off with an active licence that doesn't include Creatives", async () => {
      useSelfHostedLicense({ features: {} });

      expect(await getIsCreativesEnabled("org_1")).toBe(false);
    });

    test("is off with an inactive licence, even one that includes Creatives", async () => {
      useSelfHostedLicense({ active: false, features: { creatives: true } });

      expect(await getIsCreativesEnabled("org_1")).toBe(false);
    });

    test("is on with an active self-hosted licence that includes Creatives", async () => {
      useSelfHostedLicense({ features: { creatives: true } });

      expect(await getIsCreativesEnabled("org_1")).toBe(true);
    });
  });

  describe("getIsSpamProtectionEnabled", () => {
    test("returns false when recaptcha is not configured", async () => {
      vi.mocked(constants).IS_RECAPTCHA_CONFIGURED = false;
      useCloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.SPAM_PROTECTION]);

      const result = await getIsSpamProtectionEnabled("org_1");

      expect(result).toBe(false);
      expect(getOrganizationEntitlementsContext).not.toHaveBeenCalled();
    });

    test("uses cloud spam-protection entitlement when configured", async () => {
      useCloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.SPAM_PROTECTION]);
      expect(await getIsSpamProtectionEnabled("org_1")).toBe(true);

      useCloudPlan([]);
      expect(await getIsSpamProtectionEnabled("org_1")).toBe(false);
    });

    test("returns self-hosted spam-protection feature from active license", async () => {
      useSelfHostedLicense({ features: { spamProtection: true } });

      const result = await getIsSpamProtectionEnabled("org_1");

      expect(result).toBe(true);
    });
  });

  describe("getOrganizationWorkspacesLimit", () => {
    test("returns cloud workspaces limit when cloud license status allows usage", async () => {
      vi.mocked(constants).IS_FORMBRICKS_CLOUD = true;
      vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue({
        ...defaultEntitlementsContext,
        licenseStatus: "active",
        limits: { ...defaultEntitlementsContext.limits, workspaces: 10 },
      });

      const result = await getOrganizationWorkspacesLimit("org_1");

      expect(result).toBe(10);
    });

    test("returns Infinity when cloud workspaces limit is unbounded", async () => {
      vi.mocked(constants).IS_FORMBRICKS_CLOUD = true;
      vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue({
        ...defaultEntitlementsContext,
        licenseStatus: "no-license",
        limits: { ...defaultEntitlementsContext.limits, workspaces: null },
      });

      const result = await getOrganizationWorkspacesLimit("org_1");

      expect(result).toBe(Infinity);
    });

    test("falls back to the cloud Hobby limit when the license status does not allow usage", async () => {
      vi.mocked(constants).IS_FORMBRICKS_CLOUD = true;
      vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue({
        ...defaultEntitlementsContext,
        licenseStatus: "expired",
        limits: { ...defaultEntitlementsContext.limits, workspaces: 10 },
      });

      const result = await getOrganizationWorkspacesLimit("org_1");

      // The org's own entitlement (10) is deliberately ignored: an entitlement we cannot verify is
      // treated as no entitlement, so the free-tier allowance applies until the license resolves.
      expect(result).toBe(1);
    });

    // ENG-7563: a failed license refresh keeps the org's paid allowance while the license is in grace,
    // and falls back to Hobby once grace has ended.
    test.each([
      { licenseActive: true, expected: 10 },
      { licenseActive: false, expected: 1 },
    ])(
      "on cloud with the license server unreachable and licenseActive $licenseActive returns $expected",
      async ({ licenseActive, expected }) => {
        vi.mocked(constants).IS_FORMBRICKS_CLOUD = true;
        vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue({
          ...defaultEntitlementsContext,
          licenseActive,
          licenseStatus: "unreachable",
          limits: { ...defaultEntitlementsContext.limits, workspaces: 10 },
        });

        expect(await getOrganizationWorkspacesLimit("org_1")).toBe(expected);
      }
    );

    test("returns Infinity for self-hosted when an active license grants unlimited workspaces", async () => {
      vi.mocked(constants).IS_FORMBRICKS_CLOUD = false;
      vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue({
        ...defaultEntitlementsContext,
        source: "self_hosted_license",
        licenseStatus: "active",
        licenseFeatures: { ...defaultFeatures, workspaces: null },
        licensePlan: null,
        limits: { ...defaultEntitlementsContext.limits, workspaces: null },
      });

      const result = await getOrganizationWorkspacesLimit("org_1");

      expect(result).toBe(Infinity);
    });

    // One guard for the three shapes an unusable license can take, all of which the provider has
    // already resolved to the community cap. These prove only that this function reads the resolved
    // `limits.workspaces`; the cap *mapping* itself is proved where it happens, in
    // self-hosted-provider.test.ts ("defaults workspaces to the community limit when license is
    // inactive").
    test.each([
      {
        case: "a license that lapsed past the grace window",
        licenseActive: false,
        licenseStatus: "expired" as const,
        licenseFeatures: { ...defaultFeatures, workspaces: null },
        licensePlan: null,
      },
      {
        // Still active, but the check returned no features, so there is no allowance to read.
        case: "an active license carrying no features",
        licenseActive: true,
        licenseStatus: "active" as const,
        licenseFeatures: null,
        licensePlan: null,
      },
      {
        case: "no license key at all",
        licenseActive: false,
        licenseStatus: "no-license" as const,
        licenseFeatures: null,
        licensePlan: null,
      },
    ])(
      "returns the community limit for self-hosted with $case",
      async ({ licenseActive, licenseStatus, licenseFeatures }) => {
        vi.mocked(constants).IS_FORMBRICKS_CLOUD = false;
        vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue({
          ...defaultEntitlementsContext,
          source: "self_hosted_license",
          licenseActive,
          licenseStatus,
          licenseFeatures,
          limits: { ...defaultEntitlementsContext.limits, workspaces: 1 },
        });

        const result = await getOrganizationWorkspacesLimit("org_1");

        expect(result).toBe(1);
      }
    );

    // The licensed allowance holds whatever the live check reported, which is the point of the fix:
    // "active" is the ordinary case, and both grace entries keep the cached license active for the
    // window (getFallbackLevel, license.ts:285-295) — "unreachable" when the check never completed,
    // "expired" when it completed and the key had lapsed.
    test.each(["active", "unreachable", "expired"] as const)(
      "keeps the licensed self-hosted workspace limit when the license status is %s",
      async (licenseStatus) => {
        vi.mocked(constants).IS_FORMBRICKS_CLOUD = false;
        vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue({
          ...defaultEntitlementsContext,
          source: "self_hosted_license",
          licenseActive: true,
          licenseStatus,
          licenseFeatures: { ...defaultFeatures, workspaces: 5 },
          licensePlan: null,
          limits: { ...defaultEntitlementsContext.limits, workspaces: 5 },
        });

        const result = await getOrganizationWorkspacesLimit("org_1");

        expect(result).toBe(5);
      }
    );
  });

  describe("getIsAuditLogsEnabled", () => {
    test("returns false when audit logs are globally disabled", async () => {
      vi.mocked(constants).AUDIT_LOG_ENABLED = false;
      vi.mocked(getLicenseFeatures).mockResolvedValue({ ...defaultFeatures, auditLogs: true });

      const result = await getIsAuditLogsEnabled();

      expect(result).toBe(false);
    });

    test("returns true when audit logs are globally enabled and licensed", async () => {
      vi.mocked(constants).AUDIT_LOG_ENABLED = true;
      vi.mocked(getLicenseFeatures).mockResolvedValue({ ...defaultFeatures, auditLogs: true });

      const result = await getIsAuditLogsEnabled();

      expect(result).toBe(true);
    });

    test("returns false when auditLogs feature is not enabled", async () => {
      vi.mocked(constants).AUDIT_LOG_ENABLED = true;
      vi.mocked(getLicenseFeatures).mockResolvedValue({ ...defaultFeatures, auditLogs: false });

      const result = await getIsAuditLogsEnabled();

      expect(result).toBe(false);
    });

    test("returns false when there is no active licence, as after the grace period", async () => {
      vi.mocked(constants).AUDIT_LOG_ENABLED = true;
      vi.mocked(getLicenseFeatures).mockResolvedValue(null);

      const result = await getIsAuditLogsEnabled();

      expect(result).toBe(false);
    });

    test("returns true on Cloud from the env var alone, without consulting the licence", async () => {
      vi.mocked(constants).IS_FORMBRICKS_CLOUD = true;
      vi.mocked(constants).AUDIT_LOG_ENABLED = true;
      vi.mocked(getLicenseFeatures).mockResolvedValue(null);

      const result = await getIsAuditLogsEnabled();

      expect(result).toBe(true);
      expect(getLicenseFeatures).not.toHaveBeenCalled();
    });

    test("warns once each time the licence starts withholding audit logging", async () => {
      vi.mocked(constants).AUDIT_LOG_ENABLED = true;
      const licensed = { ...defaultFeatures, auditLogs: true };
      vi.mocked(getLicenseFeatures)
        .mockResolvedValueOnce(licensed)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(licensed)
        .mockResolvedValueOnce({ ...defaultFeatures, auditLogs: false });

      const results = [];
      for (let i = 0; i < 5; i++) results.push(await getIsAuditLogsEnabled());

      expect(results).toEqual([true, false, false, true, false]);
      expect(logger.warn).toHaveBeenCalledTimes(2);
    });

    test("returns false on Cloud when audit logs are globally disabled", async () => {
      vi.mocked(constants).IS_FORMBRICKS_CLOUD = true;
      vi.mocked(constants).AUDIT_LOG_ENABLED = false;

      const result = await getIsAuditLogsEnabled();

      expect(result).toBe(false);
    });
  });
});
