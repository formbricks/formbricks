import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  getOrganizationEntitlementLimits,
  hasOrganizationEntitlement,
  hasOrganizationEntitlementWithLicenseGuard,
} from "./checks";
import { getOrganizationEntitlementsContext } from "./provider";
import type { TOrganizationEntitlementsContext } from "./types";

vi.mock("server-only", () => ({}));

vi.mock("./provider", () => ({
  getOrganizationEntitlementsContext: vi.fn(),
}));

vi.mock("./types", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./types")>();
  return {
    ...actual,
    isEntitlementFeature: actual.isEntitlementFeature,
  };
});

const mockGetContext = vi.mocked(getOrganizationEntitlementsContext);

const baseContext: TOrganizationEntitlementsContext = {
  organizationId: "org1",
  source: "cloud_stripe",
  features: ["rbac", "spam-protection"],
  limits: { workspaces: 3, monthlyResponses: 500, monthlyWorkflowRuns: null },
  licenseActive: false,
  licenseStatus: "no-license",
  licenseFeatures: null,
  licensePlan: null,
  stripeCustomerId: "cus_1",
  subscriptionStatus: null,
  usageCycleAnchor: null,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("hasOrganizationEntitlement", () => {
  test("returns true when feature is present", async () => {
    mockGetContext.mockResolvedValue(baseContext);
    expect(await hasOrganizationEntitlement("org1", "rbac")).toBe(true);
  });

  test("returns false when feature is absent", async () => {
    mockGetContext.mockResolvedValue(baseContext);
    expect(await hasOrganizationEntitlement("org1", "hide-branding")).toBe(false);
  });

  test("returns false for unknown feature key", async () => {
    mockGetContext.mockResolvedValue(baseContext);
    expect(await hasOrganizationEntitlement("org1", "not-a-feature")).toBe(false);
  });
});

describe("hasOrganizationEntitlementWithLicenseGuard", () => {
  test("returns true when no license and feature present", async () => {
    mockGetContext.mockResolvedValue(baseContext);
    expect(await hasOrganizationEntitlementWithLicenseGuard("org1", "rbac")).toBe(true);
  });

  test("returns false for trial-restricted follow-ups while trialing", async () => {
    mockGetContext.mockResolvedValue({
      ...baseContext,
      features: ["follow-ups"],
      subscriptionStatus: "trialing",
    });
    expect(await hasOrganizationEntitlementWithLicenseGuard("org1", "follow-ups")).toBe(false);
  });

  test("returns false for trial-restricted custom links while trialing", async () => {
    mockGetContext.mockResolvedValue({
      ...baseContext,
      features: ["custom-links-in-surveys"],
      subscriptionStatus: "trialing",
    });
    expect(await hasOrganizationEntitlementWithLicenseGuard("org1", "custom-links-in-surveys")).toBe(false);
  });

  test("returns false for trial-restricted custom redirect while trialing", async () => {
    mockGetContext.mockResolvedValue({
      ...baseContext,
      features: ["custom-redirect-url"],
      subscriptionStatus: "trialing",
    });
    expect(await hasOrganizationEntitlementWithLicenseGuard("org1", "custom-redirect-url")).toBe(false);
  });

  test("returns false when feature not present", async () => {
    mockGetContext.mockResolvedValue(baseContext);
    expect(await hasOrganizationEntitlementWithLicenseGuard("org1", "hide-branding")).toBe(false);
  });

  test("returns false for unknown feature key", async () => {
    mockGetContext.mockResolvedValue(baseContext);
    expect(await hasOrganizationEntitlementWithLicenseGuard("org1", "not-a-feature")).toBe(false);
  });

  test("returns false when license is inactive", async () => {
    mockGetContext.mockResolvedValue({
      ...baseContext,
      licenseStatus: "expired",
    });
    expect(await hasOrganizationEntitlementWithLicenseGuard("org1", "rbac")).toBe(false);
  });

  // ENG-7563: a failed refresh leaves the license in grace (`licenseActive` with its last verified
  // features, status "unreachable"). Cloud keeps honouring paid entitlements through it, but still
  // refuses what the license server actually refused and a license nobody could ever verify. The full
  // status table is in cloud-license.test.ts; these prove the guard applies it.
  test.each([
    {
      case: "unreachable in grace",
      licenseActive: true,
      licenseStatus: "unreachable" as const,
      allowed: true,
    },
    {
      case: "unreachable past grace",
      licenseActive: false,
      licenseStatus: "unreachable" as const,
      allowed: false,
    },
    {
      case: "answered expired in grace",
      licenseActive: true,
      licenseStatus: "expired" as const,
      allowed: false,
    },
  ])("cloud license $case → $allowed", async ({ licenseActive, licenseStatus, allowed }) => {
    mockGetContext.mockResolvedValue({
      ...baseContext,
      licenseActive,
      licenseStatus,
      licenseFeatures: { accessControl: true } as TOrganizationEntitlementsContext["licenseFeatures"],
      licensePlan: null,
    });
    expect(await hasOrganizationEntitlementWithLicenseGuard("org1", "rbac")).toBe(allowed);
  });

  test("still applies the last verified license features while the license server is unreachable", async () => {
    mockGetContext.mockResolvedValue({
      ...baseContext,
      licenseActive: true,
      licenseStatus: "unreachable",
      licenseFeatures: { accessControl: false } as TOrganizationEntitlementsContext["licenseFeatures"],
      licensePlan: null,
    });
    expect(await hasOrganizationEntitlementWithLicenseGuard("org1", "rbac")).toBe(false);
  });

  test("returns true when license active and mapped feature enabled", async () => {
    mockGetContext.mockResolvedValue({
      ...baseContext,
      licenseStatus: "active",
      licenseFeatures: { accessControl: true } as TOrganizationEntitlementsContext["licenseFeatures"],
      licensePlan: null,
    });
    expect(await hasOrganizationEntitlementWithLicenseGuard("org1", "rbac")).toBe(true);
  });

  test("returns false when license active but mapped feature disabled", async () => {
    mockGetContext.mockResolvedValue({
      ...baseContext,
      licenseStatus: "active",
      licenseFeatures: { accessControl: false } as TOrganizationEntitlementsContext["licenseFeatures"],
      licensePlan: null,
    });
    expect(await hasOrganizationEntitlementWithLicenseGuard("org1", "rbac")).toBe(false);
  });

  test("returns true when license active and ai-smart-tools mapped feature enabled", async () => {
    mockGetContext.mockResolvedValue({
      ...baseContext,
      features: ["ai-smart-tools"],
      licenseStatus: "active",
      licenseFeatures: { aiSmartTools: true } as TOrganizationEntitlementsContext["licenseFeatures"],
      licensePlan: null,
    });
    expect(await hasOrganizationEntitlementWithLicenseGuard("org1", "ai-smart-tools")).toBe(true);
  });

  test("returns false when license active but ai-smart-tools mapped feature disabled", async () => {
    mockGetContext.mockResolvedValue({
      ...baseContext,
      features: ["ai-smart-tools"],
      licenseStatus: "active",
      licenseFeatures: { aiSmartTools: false } as TOrganizationEntitlementsContext["licenseFeatures"],
      licensePlan: null,
    });
    expect(await hasOrganizationEntitlementWithLicenseGuard("org1", "ai-smart-tools")).toBe(false);
  });

  test("returns true when license active and workflows mapped feature enabled", async () => {
    mockGetContext.mockResolvedValue({
      ...baseContext,
      features: ["workflows"],
      licenseStatus: "active",
      licenseFeatures: { workflows: true } as TOrganizationEntitlementsContext["licenseFeatures"],
      licensePlan: null,
    });
    expect(await hasOrganizationEntitlementWithLicenseGuard("org1", "workflows")).toBe(true);
  });

  test("returns false when license active but workflows mapped feature disabled", async () => {
    mockGetContext.mockResolvedValue({
      ...baseContext,
      features: ["workflows"],
      licenseStatus: "active",
      licenseFeatures: { workflows: false } as TOrganizationEntitlementsContext["licenseFeatures"],
      licensePlan: null,
    });
    expect(await hasOrganizationEntitlementWithLicenseGuard("org1", "workflows")).toBe(false);
  });

  test("returns false when license active but data-retention mapped to dataRetention, which it lacks", async () => {
    mockGetContext.mockResolvedValue({
      ...baseContext,
      features: ["data-retention"],
      licenseStatus: "active",
      licenseFeatures: { dataRetention: false } as TOrganizationEntitlementsContext["licenseFeatures"],
      licensePlan: null,
    });
    expect(await hasOrganizationEntitlementWithLicenseGuard("org1", "data-retention")).toBe(false);
  });

  test("returns true when license active and feature has no license mapping", async () => {
    mockGetContext.mockResolvedValue({
      ...baseContext,
      features: ["custom-redirect-url"],
      licenseStatus: "active",
      subscriptionStatus: "active",
      licenseFeatures: {} as TOrganizationEntitlementsContext["licenseFeatures"],
      licensePlan: null,
    });
    expect(await hasOrganizationEntitlementWithLicenseGuard("org1", "custom-redirect-url")).toBe(true);
  });

  test("does not affect unrelated features while trialing", async () => {
    mockGetContext.mockResolvedValue({
      ...baseContext,
      features: ["rbac"],
      subscriptionStatus: "trialing",
    });
    expect(await hasOrganizationEntitlementWithLicenseGuard("org1", "rbac")).toBe(true);
  });
});

describe("getOrganizationEntitlementLimits", () => {
  test("returns limits from context", async () => {
    mockGetContext.mockResolvedValue(baseContext);
    expect(await getOrganizationEntitlementLimits("org1")).toEqual({
      workspaces: 3,
      monthlyResponses: 500,
      monthlyWorkflowRuns: null,
    });
  });
});
