import {
  cloudPlan,
  defaultEntitlementsContext,
  defaultFeatures,
  selfHostedLicense,
  useCloudPlan,
  useSelfHostedLicense,
} from "./__mocks__/utils-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import * as constants from "@/lib/constants";
import { CLOUD_STRIPE_FEATURE_LOOKUP_KEYS } from "@/modules/billing/lib/stripe-catalog";
import { getOrganizationEntitlementsContext } from "@/modules/entitlements/lib/provider";
import { getLicenseFeatures } from "./license";
import {
  getAccessControlPermission,
  getIsContactsEnabled,
  getIsCreativesEnabled,
  getIsDashboardViewerRoleEnabled,
  getIsDashboardsEnabled,
  getIsDataRetentionEnabled,
  getIsFeedbackDirectoriesEnabled,
  getIsMultiOrgEnabled,
  getIsQuotasEnabled,
  getIsSamlSsoEnabled,
  getIsSsoEnabled,
  getIsTwoFactorAuthEnabled,
  getIsWorkflowsEnabled,
  getRemoveBrandingPermission,
} from "./utils";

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

    test("uses cloud hide-branding entitlement for remove-branding", async () => {
      useCloudPlan([CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.HIDE_BRANDING]);
      expect(await getRemoveBrandingPermission("org_1")).toBe(true);

      useCloudPlan([]);
      expect(await getRemoveBrandingPermission("org_1")).toBe(false);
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
});
