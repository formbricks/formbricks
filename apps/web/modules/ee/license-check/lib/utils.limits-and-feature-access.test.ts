import {
  defaultEntitlementsContext,
  defaultFeatures,
  useCloudPlan,
  useSelfHostedLicense,
} from "./__mocks__/utils-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import * as constants from "@/lib/constants";
import { CLOUD_STRIPE_FEATURE_LOOKUP_KEYS } from "@/modules/billing/lib/stripe-catalog";
import { getOrganizationEntitlementsContext } from "@/modules/entitlements/lib/provider";
import { getLicenseFeatures } from "./license";
import { getIsAuditLogsEnabled, getIsSpamProtectionEnabled, getOrganizationWorkspacesLimit } from "./utils";

describe("License Utils", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(constants).IS_FORMBRICKS_CLOUD = false;
    vi.mocked(constants).IS_RECAPTCHA_CONFIGURED = true;
    vi.mocked(constants).AUDIT_LOG_ENABLED = true;

    vi.mocked(getLicenseFeatures).mockResolvedValue(defaultFeatures);
    vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue(defaultEntitlementsContext);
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
