import {
  envMock,
  mockCache,
  mockFetchedLicenseDetailsFeatures,
  mockLicenseCache,
  mockLogger,
} from "./__mocks__/license-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Mock } from "vitest";
import { prisma } from "@formbricks/database";
import { getInstanceId, getInstanceInfo } from "@/lib/instance";
import { TEnterpriseLicenseDetails } from "@/modules/ee/license-check/types/enterprise-license";

describe("License Core Logic", () => {
  let originalProcessEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalProcessEnv = { ...process.env };
    vi.resetAllMocks();
    mockCache.get.mockReset();
    mockCache.set.mockReset();
    mockCache.del.mockReset();
    mockCache.exists.mockReset();
    mockCache.tryLock.mockReset();
    mockCache.withCache.mockReset();
    mockLogger.error.mockReset();
    mockLogger.warn.mockReset();
    mockLogger.info.mockReset();
    mockLogger.debug.mockReset();
    vi.stubGlobal("fetch", vi.fn());

    // Set up default mock implementations for Result types
    // fetchLicense uses get with TCachedFetchResult wrapper + distributed lock; getPreviousResult uses get with :previous_result key
    mockCache.get.mockResolvedValue({ ok: true, data: null });
    mockCache.exists.mockResolvedValue({ ok: true, data: false }); // default: cache miss
    mockCache.tryLock.mockResolvedValue({ ok: true, data: true }); // default: lock acquired
    mockCache.set.mockResolvedValue({ ok: true });

    vi.mocked(prisma.response.count).mockResolvedValue(100);
    vi.mocked(prisma.organization.findFirst).mockResolvedValue({
      id: "test-org-id",
      createdAt: new Date("2024-01-01"),
    } as Awaited<ReturnType<typeof prisma.organization.findFirst>>);
    vi.mocked(getInstanceId).mockResolvedValue("test-hashed-instance-id");
    vi.mocked(getInstanceInfo).mockResolvedValue({
      instanceId: "test-hashed-instance-id",
      createdAt: new Date("2024-01-01"),
    });
    vi.clearAllMocks();
    // Mock window to be undefined for server-side tests
    vi.stubGlobal("window", undefined);
  });

  afterEach(() => {
    process.env = originalProcessEnv;
    vi.unstubAllGlobals();
  });

  describe("getEnterpriseLicense", () => {
    const mockFetchedLicenseDetails: TEnterpriseLicenseDetails = {
      status: "active",
      features: mockFetchedLicenseDetailsFeatures,
    };

    const expectedActiveLicenseState = {
      active: true,
      features: mockFetchedLicenseDetails.features,
      lastChecked: expect.any(Date),
      isPendingDowngrade: false,
      fallbackLevel: "live" as const,
      status: "active" as const,
    };

    test("should return cached license from FETCH_LICENSE_CACHE_KEY if available and valid", async () => {
      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      // Mock cache hit: get returns wrapped license for status key
      mockLicenseCache({ license: mockFetchedLicenseDetails });

      const license = await getEnterpriseLicense();
      expect(license).toEqual(expectedActiveLicenseState);
      expect(mockCache.get).toHaveBeenCalledWith(expect.stringContaining("fb:license:"));
      // Should have checked cache but NOT acquired lock or called fetch
      expect(mockCache.tryLock).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    });

    test("should fetch license if not in FETCH_LICENSE_CACHE_KEY", async () => {
      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      // Default mocks give cache miss (get returns null)
      fetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ data: mockFetchedLicenseDetails }),
      });

      const license = await getEnterpriseLicense();

      expect(fetch).toHaveBeenCalledTimes(1);
      expect(mockCache.get).toHaveBeenCalledWith(expect.stringContaining("fb:license:"));
      // Should have tried to acquire lock and set the cache
      expect(mockCache.tryLock).toHaveBeenCalled();
      expect(mockCache.set).toHaveBeenCalled();
      expect(license).toEqual(expectedActiveLicenseState);
    });

    test("stores the feature set at once when a feature leaves a key that is still active", async () => {
      const { getEnterpriseLicense } = await import("./license");

      // The stored result is recent and active, with a feature the key no longer includes.
      mockLicenseCache({
        previousResult: {
          active: true,
          features: { ...mockFetchedLicenseDetailsFeatures, workflows: true },
          lastChecked: new Date().toISOString(),
        },
        license: {
          ...mockFetchedLicenseDetails,
          features: { ...mockFetchedLicenseDetailsFeatures, workflows: false },
        },
      });

      await getEnterpriseLicense();

      expect(mockCache.set).toHaveBeenCalledWith(
        expect.stringContaining(":previous_result"),
        expect.objectContaining({
          features: expect.objectContaining({ workflows: false }),
        }),
        expect.anything()
      );
    });

    test("parses data retention as granted when the license server sends it", async () => {
      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      fetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            data: {
              ...mockFetchedLicenseDetails,
              features: { ...mockFetchedLicenseDetailsFeatures, dataRetention: true },
            },
          }),
      });

      const license = await getEnterpriseLicense();

      expect(license.features?.dataRetention).toBe(true);
    });

    // A license server that predates the flag omits the key; it must parse as not granted rather than
    // fail validation and take the license down with it.
    test("defaults data retention to off when the license server omits it", async () => {
      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;
      const { dataRetention: _omitted, ...featuresWithoutDataRetention } = mockFetchedLicenseDetailsFeatures;

      fetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            data: { ...mockFetchedLicenseDetails, features: featuresWithoutDataRetention },
          }),
      });

      const license = await getEnterpriseLicense();

      expect(license.active).toBe(true);
      expect(license.features?.dataRetention).toBe(false);
    });

    // Same rule for Creatives (ENG-6602): a licence server that predates the flag keeps Creatives off.
    test.each([
      ["omits creatives", undefined, false],
      ["sends creatives: true", true, true],
    ])("parses the creatives flag when the license server %s", async (_case, creatives, expected) => {
      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;
      const { creatives: _omitted, ...featuresWithoutCreatives } = mockFetchedLicenseDetailsFeatures;

      fetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            data: {
              ...mockFetchedLicenseDetails,
              features:
                creatives === undefined
                  ? featuresWithoutCreatives
                  : { ...featuresWithoutCreatives, creatives },
            },
          }),
      });

      const license = await getEnterpriseLicense();

      expect(license.active).toBe(true);
      expect(license.features?.creatives).toBe(expected);
    });

    // ADR 0104: the license server marks a self-serve key with `plan: lite | pro`. A key without it, or
    // with a value this app does not know, carries no plan, which the feature-access lookup reads as a
    // contract. An unknown value must not fail validation and take the license down with it.
    test.each([
      ["sends plan: lite", "lite", "lite"],
      ["sends plan: pro", "pro", "pro"],
      ["omits the plan", undefined, undefined],
      ["sends an unknown plan", "enterprise", undefined],
    ])("reads the license plan when the license server %s", async (_case, plan, expected) => {
      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      fetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            data: plan === undefined ? mockFetchedLicenseDetails : { ...mockFetchedLicenseDetails, plan },
          }),
      });

      const license = await getEnterpriseLicense();

      expect(license.active).toBe(true);
      expect(license.plan).toBe(expected);
    });

    test("keeps the license plan through the grace period", async () => {
      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      mockLicenseCache({
        previousResult: {
          active: true,
          features: { removeBranding: true, workspaces: 5 },
          lastChecked: new Date(Date.now() - 24 * 60 * 60 * 1000),
          plan: "lite",
        },
      });
      fetch.mockResolvedValueOnce({ ok: false, status: 500 });

      const license = await getEnterpriseLicense();

      expect(license).toMatchObject({ active: true, fallbackLevel: "grace", plan: "lite" });
    });

    // Tripwire for the `NODE_ENV: "test"` key in the `@/lib/env` mock in `__mocks__/license-setup.ts`.
    // license.ts skips its in-memory cache only while env.NODE_ENV is "test"; drop the key and the
    // cache goes live, letting license state bleed between tests in this file. Without this test
    // that regression is silent — the suite just becomes order-dependent.
    test("bypasses the in-memory cache so repeated calls re-read the license", async () => {
      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      fetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ data: mockFetchedLicenseDetails }),
      });

      await getEnterpriseLicense();
      const cacheReadsAfterFirstCall = mockCache.get.mock.calls.length;
      await getEnterpriseLicense();

      expect(mockCache.get.mock.calls.length).toBeGreaterThan(cacheReadsAfterFirstCall);
    });

    // The other side of the same guard: outside tests the in-memory cache is what keeps a busy
    // instance from re-reading license state on every call, and only this test exercises it.
    test("serves the in-memory cache within its TTL when not running under test", async () => {
      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      fetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ data: mockFetchedLicenseDetails }),
      });

      // The guard re-reads env.NODE_ENV on every call, so flipping it on the mock is enough.
      // Resetting the module registry instead would rebuild every mock this file shares.
      envMock.NODE_ENV = "production";

      try {
        const first = await getEnterpriseLicense();
        const cacheReadsAfterFirstCall = mockCache.get.mock.calls.length;
        const second = await getEnterpriseLicense();

        expect(second).toEqual(first);
        expect(mockCache.get.mock.calls).toHaveLength(cacheReadsAfterFirstCall);
      } finally {
        envMock.NODE_ENV = "test";
      }
    });

    test("should use previous result if fetch fails and previous result exists and is within grace period", async () => {
      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      const previousTime = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000); // 1 day ago, within grace period
      const mockPreviousResult = {
        active: true,
        features: { removeBranding: true, workspaces: 5 },
        lastChecked: previousTime,
        version: 1,
      };

      // Cache miss for fetch (get null, exists false) -> fetch fails -> null
      // getPreviousResult returns previous result for :previous_result key
      mockLicenseCache({ previousResult: mockPreviousResult });

      fetch.mockResolvedValueOnce({ ok: false, status: 500 });

      const license = await getEnterpriseLicense();

      expect(mockCache.get).toHaveBeenCalled();
      expect(license).toEqual({
        active: true,
        features: mockPreviousResult.features,
        lastChecked: previousTime,
        isPendingDowngrade: true,
        fallbackLevel: "grace" as const,
        status: "unreachable" as const,
      });
    });

    // ENG-7563: grace reports a refusal recorded in the stored previous result, and ignores a value
    // there that is not one (an older or corrupted blob), which reads as plain "unreachable".
    test.each([
      { lastRefusal: "instance_mismatch", status: "instance_mismatch" },
      { lastRefusal: "bogus", status: "unreachable" },
      { lastRefusal: undefined, status: "unreachable" },
    ])(
      "reports grace as $status when the stored refusal is $lastRefusal",
      async ({ lastRefusal, status }) => {
        const { getEnterpriseLicense } = await import("./license");
        const fetch = global.fetch as Mock;

        mockLicenseCache({
          previousResult: {
            active: true,
            features: { removeBranding: true, workspaces: 5 },
            lastChecked: new Date(Date.now() - 24 * 60 * 60 * 1000),
            lastRefusal,
          },
        });
        fetch.mockResolvedValueOnce({ ok: false, status: 500 });

        const license = await getEnterpriseLicense();

        expect(license).toMatchObject({ active: true, fallbackLevel: "grace", status });
      }
    );

    // The sibling of the test above, and the case every other grace test here misses: the check
    // does not fail, it succeeds and reports the key as expired. getFallbackLevel treats any
    // non-active answer as grace, so the instance keeps its cached allowance for the rest of the
    // window and only the status reflects the lapse. Entitlements that read `active` (the workspace
    // limit, the bigger upload size) therefore hold; ones reading `status` would not.
    test("should stay in grace when a completed check reports the license expired", async () => {
      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      const previousTime = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000); // 1 day ago, within grace period
      const mockPreviousResult = {
        active: true,
        features: { removeBranding: true, workspaces: 5 },
        lastChecked: previousTime,
        version: 1,
      };

      mockLicenseCache({ previousResult: mockPreviousResult });

      // A healthy 200 from the license server, not a failure — the key itself has lapsed.
      fetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ data: { ...mockFetchedLicenseDetails, status: "expired" } }),
      });

      const license = await getEnterpriseLicense();

      expect(license).toEqual({
        active: true,
        // The cached features, not the ones the expired response carried.
        features: mockPreviousResult.features,
        lastChecked: previousTime,
        isPendingDowngrade: true,
        fallbackLevel: "grace" as const,
        status: "expired" as const,
      });
    });

    test("should return inactive and set new previousResult if fetch fails and previous result is outside grace period", async () => {
      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      const previousTime = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000); // 5 days ago, outside grace period
      const mockPreviousResult = {
        active: true,
        features: { removeBranding: true },
        lastChecked: previousTime,
        version: 1,
      };

      // Cache miss -> fetch fails -> null; getPreviousResult returns old previous result
      mockLicenseCache({ previousResult: mockPreviousResult });

      fetch.mockResolvedValueOnce({ ok: false, status: 500 });

      const license = await getEnterpriseLicense();

      expect(mockCache.get).toHaveBeenCalled();
      expect(mockCache.set).toHaveBeenCalledWith(
        expect.stringContaining("fb:license:"),
        {
          active: false,
          features: {
            isMultiOrgEnabled: false,
            workspaces: 1,
            twoFactorAuth: false,
            sso: false,
            whitelabel: false,
            removeBranding: false,
            contacts: false,
            aiSmartTools: false,
            saml: false,
            spamProtection: false,
            auditLogs: false,
            accessControl: false,
            quotas: false,
            feedbackDirectories: false,
            dashboards: false,
            workflows: false,
            dataRetention: false,
            creatives: false,
          },
          lastChecked: expect.any(Date),
        },
        expect.any(Number)
      );
      expect(license).toEqual({
        active: false,
        features: {
          isMultiOrgEnabled: false,
          workspaces: 1,
          twoFactorAuth: false,
          sso: false,
          whitelabel: false,
          removeBranding: false,
          contacts: false,
          aiSmartTools: false,
          saml: false,
          spamProtection: false,
          auditLogs: false,
          accessControl: false,
          quotas: false,
          feedbackDirectories: false,
          dashboards: false,
          workflows: false,
          dataRetention: false,
          creatives: false,
        },
        lastChecked: expect.any(Date),
        isPendingDowngrade: false,
        fallbackLevel: "default" as const,
        status: "unreachable" as const,
      });
    });
  });
});
