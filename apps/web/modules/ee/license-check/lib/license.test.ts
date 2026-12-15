import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Mock } from "vitest";
import { prisma } from "@formbricks/database";
import { getInstanceId, getInstanceInfo } from "@/lib/instance";
import {
  TEnterpriseLicenseDetails,
  TEnterpriseLicenseFeatures,
} from "@/modules/ee/license-check/types/enterprise-license";

// Hoisted so the memory-cache test below can flip NODE_ENV on the very object the module under
// test reads. getEnterpriseLicense skips its in-memory cache while NODE_ENV is "test", so license
// state cannot bleed between tests here; dropping that key re-enables the cache silently.
const { envMock } = vi.hoisted(() => ({
  envMock: {
    ENTERPRISE_LICENSE_KEY: "test-license-key",
    ENVIRONMENT: "production",

    FORMBRICKS_COM_URL: "https://app.formbricks.com",
    HTTPS_PROXY: undefined,
    HTTP_PROXY: undefined,
    NODE_ENV: "test",
  },
}));

// Mock declarations must be at the top level
vi.mock("@/lib/env", () => ({ env: envMock }));

const mockCache = {
  get: vi.fn(),
  set: vi.fn(),
  del: vi.fn(),
  exists: vi.fn(),
  tryLock: vi.fn(),
  withCache: vi.fn(),
  getRedisClient: vi.fn(),
};

vi.mock("@/lib/cache", () => ({
  cache: mockCache,
}));

// Mock the createCacheKey functions
vi.mock("@formbricks/cache", () => ({
  createCacheKey: {
    license: {
      status: (identifier: string) => `fb:license:${identifier}:status`,
      previous_result: (identifier: string) => `fb:license:${identifier}:previous_result`,
      fetch_lock: (identifier: string) => `fb:license:${identifier}:fetch_lock`,
    },
    custom: (namespace: string, identifier: string, subResource?: string) => {
      const base = `fb:${namespace}:${identifier}`;
      return subResource ? `${base}:${subResource}` : base;
    },
  },
}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    response: {
      count: vi.fn(),
    },
    organization: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
  },
}));

const mockLogger = {
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
  debug: vi.fn(),
};

vi.mock("@formbricks/logger", () => ({
  logger: mockLogger,
}));

vi.mock("@/lib/instance", () => ({
  getInstanceId: vi.fn(),
  getInstanceInfo: vi.fn(),
}));

// Mock constants as they are used in the original license.ts indirectly
vi.mock("@/lib/constants", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...(typeof actual === "object" && actual !== null ? actual : {}),
    IS_FORMBRICKS_CLOUD: false, // Default to self-hosted for most tests
    // Keep false so the normal instanceId + guard logic is exercised. No real
    // network calls are made: global.fetch and getInstanceId() are both mocked
    // at the top of this file, so the license server is never actually reached.
    E2E_TESTING: false,
    REVALIDATION_INTERVAL: 3600, // Example value
    ENTERPRISE_LICENSE_KEY: "test-license-key",
  };
});

// The full feature set a license server answer must carry to pass validation.
const mockFetchedLicenseDetailsFeatures: TEnterpriseLicenseFeatures = {
  isMultiOrgEnabled: true,
  contacts: true,
  workspaces: 10,
  whitelabel: true,
  removeBranding: true,
  twoFactorAuth: true,
  sso: true,
  saml: true,
  spamProtection: true,
  aiSmartTools: false,
  auditLogs: true,
  accessControl: true,
  quotas: true,
  feedbackDirectories: false,
  dashboards: false,
  workflows: false,
  dataRetention: false,
  creatives: false,
};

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
      mockCache.get.mockImplementation(async (key: string) => {
        if (key.includes(":previous_result")) {
          return { ok: true, data: null };
        }
        if (key.includes(":status")) {
          return { ok: true, data: { value: mockFetchedLicenseDetails } };
        }
        return { ok: true, data: null };
      });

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
        json: async () => ({ data: mockFetchedLicenseDetails }),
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
      mockCache.get.mockImplementation(async (key: string) => {
        if (key.includes(":previous_result")) {
          return {
            ok: true,
            data: {
              active: true,
              features: { ...mockFetchedLicenseDetailsFeatures, workflows: true },
              lastChecked: new Date().toISOString(),
            },
          };
        }
        if (key.includes(":status")) {
          return {
            ok: true,
            data: {
              value: {
                ...mockFetchedLicenseDetails,
                features: { ...mockFetchedLicenseDetailsFeatures, workflows: false },
              },
            },
          };
        }
        return { ok: true, data: null };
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
        json: async () => ({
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
        json: async () => ({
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
        json: async () => ({
          data: {
            ...mockFetchedLicenseDetails,
            features:
              creatives === undefined ? featuresWithoutCreatives : { ...featuresWithoutCreatives, creatives },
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
        json: async () => ({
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

      mockCache.get.mockImplementation(async (key: string) => {
        if (key.includes(":previous_result")) {
          return {
            ok: true,
            data: {
              active: true,
              features: { removeBranding: true, workspaces: 5 },
              lastChecked: new Date(Date.now() - 24 * 60 * 60 * 1000),
              plan: "lite",
            },
          };
        }
        return { ok: true, data: null };
      });
      fetch.mockResolvedValueOnce({ ok: false, status: 500 });

      const license = await getEnterpriseLicense();

      expect(license).toMatchObject({ active: true, fallbackLevel: "grace", plan: "lite" });
    });

    // Tripwire for the `NODE_ENV: "test"` key in the `@/lib/env` mock at the top of this file.
    // license.ts skips its in-memory cache only while env.NODE_ENV is "test"; drop the key and the
    // cache goes live, letting license state bleed between tests in this file. Without this test
    // that regression is silent — the suite just becomes order-dependent.
    test("bypasses the in-memory cache so repeated calls re-read the license", async () => {
      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      fetch.mockResolvedValue({
        ok: true,
        json: async () => ({ data: mockFetchedLicenseDetails }),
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
        json: async () => ({ data: mockFetchedLicenseDetails }),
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
      mockCache.get.mockImplementation(async (key: string) => {
        if (key.includes(":previous_result")) {
          return { ok: true, data: mockPreviousResult };
        }
        return { ok: true, data: null };
      });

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

        mockCache.get.mockImplementation(async (key: string) => {
          if (key.includes(":previous_result")) {
            return {
              ok: true,
              data: {
                active: true,
                features: { removeBranding: true, workspaces: 5 },
                lastChecked: new Date(Date.now() - 24 * 60 * 60 * 1000),
                lastRefusal,
              },
            };
          }
          return { ok: true, data: null };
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

      mockCache.get.mockImplementation(async (key: string) => {
        if (key.includes(":previous_result")) {
          return { ok: true, data: mockPreviousResult };
        }
        return { ok: true, data: null };
      });

      // A healthy 200 from the license server, not a failure — the key itself has lapsed.
      fetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: { ...mockFetchedLicenseDetails, status: "expired" } }),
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
      mockCache.get.mockImplementation(async (key: string) => {
        if (key.includes(":previous_result")) {
          return { ok: true, data: mockPreviousResult };
        }
        return { ok: true, data: null };
      });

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

    test("should return inactive with default features if fetch fails and no previous result (initial fail)", async () => {
      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      // Cache miss -> fetch fails; no previous result (default get returns null)
      fetch.mockRejectedValueOnce(new Error("Network error"));

      const license = await getEnterpriseLicense();
      const expectedFeatures: TEnterpriseLicenseFeatures = {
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
      };
      expect(mockCache.set).toHaveBeenCalledWith(
        expect.stringContaining("fb:license:"),
        {
          active: false,
          features: expectedFeatures,
          lastChecked: expect.any(Date),
        },
        expect.any(Number)
      );
      expect(license).toEqual({
        active: false,
        features: expectedFeatures,
        lastChecked: expect.any(Date),
        isPendingDowngrade: false,
        fallbackLevel: "default" as const,
        status: "unreachable" as const,
      });
    });

    test("should return inactive license if ENTERPRISE_LICENSE_KEY is not set in env", async () => {
      // Reset all mocks first
      vi.resetAllMocks();
      mockCache.get.mockReset();
      mockCache.set.mockReset();
      mockCache.withCache.mockReset();
      const fetch = global.fetch as Mock;
      fetch.mockReset();

      // Reset modules so the dynamic import below gets a fresh module with the new env mock
      vi.resetModules();
      // Mock the env module with empty license key
      vi.doMock("@/lib/env", () => ({
        env: {
          ENTERPRISE_LICENSE_KEY: "",

          FORMBRICKS_COM_URL: "https://app.formbricks.com",
          HTTPS_PROXY: undefined,
          HTTP_PROXY: undefined,
        },
      }));

      // Re-import the module to apply the new mock
      const { getEnterpriseLicense } = await import("./license");
      const license = await getEnterpriseLicense();

      expect(license).toEqual({
        active: false,
        features: null,
        lastChecked: expect.any(Date),
        isPendingDowngrade: false,
        fallbackLevel: "default" as const,
        status: "no-license" as const,
      });
      expect(mockCache.get).not.toHaveBeenCalled();
      expect(mockCache.set).not.toHaveBeenCalled();
      expect(mockCache.exists).not.toHaveBeenCalled();
      expect(mockCache.tryLock).not.toHaveBeenCalled();
    });

    test("should handle fetch throwing an error and use grace period or return inactive", async () => {
      // Runs after "no-license" test which uses vi.doMock; env may have empty key
      vi.resetModules();
      vi.doMock("@/lib/env", () => ({
        env: {
          ENTERPRISE_LICENSE_KEY: "test-license-key",
          ENVIRONMENT: "production",

          FORMBRICKS_COM_URL: "https://app.formbricks.com",
          HTTPS_PROXY: undefined,
          HTTP_PROXY: undefined,
        },
      }));

      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      // Cache miss -> fetch throws -> no previous result -> handleInitialFailure
      fetch.mockRejectedValueOnce(new Error("Network error"));

      const license = await getEnterpriseLicense();
      expect(license).toEqual({
        active: false,
        features: expect.objectContaining({
          isMultiOrgEnabled: false,
          workspaces: 1,
          removeBranding: false,
        }),
        lastChecked: expect.any(Date),
        isPendingDowngrade: false,
        fallbackLevel: "default" as const,
        status: "unreachable" as const,
      });
    });

    test("should return invalid_license when API returns 400 (bad license key)", async () => {
      vi.resetModules();
      vi.doMock("@/lib/env", () => ({
        env: {
          ENTERPRISE_LICENSE_KEY: "test-license-key",
          ENVIRONMENT: "production",

          FORMBRICKS_COM_URL: "https://app.formbricks.com",
          HTTPS_PROXY: undefined,
          HTTP_PROXY: undefined,
        },
      }));

      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      mockCache.get.mockResolvedValue({ ok: true, data: null });
      fetch.mockResolvedValueOnce({ ok: false, status: 400 });

      const license = await getEnterpriseLicense();

      expect(license).toEqual({
        active: false,
        features: expect.objectContaining({ workspaces: 1 }),
        lastChecked: expect.any(Date),
        isPendingDowngrade: false,
        fallbackLevel: "default" as const,
        status: "invalid_license" as const,
      });
    });

    test("should return instance_mismatch when API returns 403", async () => {
      vi.resetModules();
      vi.doMock("@/lib/env", () => ({
        env: {
          ENTERPRISE_LICENSE_KEY: "test-license-key",
          ENVIRONMENT: "production",

          FORMBRICKS_COM_URL: "https://app.formbricks.com",
          HTTPS_PROXY: undefined,
          HTTP_PROXY: undefined,
        },
      }));

      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      mockCache.get.mockResolvedValue({ ok: true, data: null });
      fetch.mockResolvedValueOnce({ ok: false, status: 403 });

      const license = await getEnterpriseLicense();

      expect(license).toEqual({
        active: false,
        features: expect.objectContaining({ workspaces: 1 }),
        lastChecked: expect.any(Date),
        isPendingDowngrade: false,
        fallbackLevel: "default" as const,
        status: "instance_mismatch" as const,
      });
    });

    test("should skip polling and fetch directly when Redis is unavailable (tryLock error)", async () => {
      vi.resetModules();
      vi.doMock("@/lib/env", () => ({
        env: {
          ENTERPRISE_LICENSE_KEY: "test-license-key",
          ENVIRONMENT: "production",

          FORMBRICKS_COM_URL: "https://app.formbricks.com",
          HTTPS_PROXY: undefined,
          HTTP_PROXY: undefined,
        },
      }));

      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      const mockLicense: TEnterpriseLicenseDetails = {
        status: "active",
        features: {
          isMultiOrgEnabled: true,
          contacts: true,
          workspaces: 10,
          whitelabel: true,
          removeBranding: true,
          twoFactorAuth: true,
          sso: true,
          saml: true,
          spamProtection: true,
          aiSmartTools: false,
          auditLogs: true,
          accessControl: true,
          quotas: true,
          feedbackDirectories: false,
          dashboards: false,
          workflows: false,
          dataRetention: false,
          creatives: false,
        },
      };

      // Redis is down: cache.get returns error, tryLock returns error
      mockCache.get.mockResolvedValue({ ok: false, error: { code: "redis_connection_error" } });
      mockCache.tryLock.mockResolvedValue({ ok: false, error: { code: "redis_connection_error" } });

      fetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: mockLicense }),
      });

      const startTime = Date.now();
      const license = await getEnterpriseLicense();
      const elapsed = Date.now() - startTime;

      // Should NOT have waited for polling — should complete quickly
      expect(elapsed).toBeLessThan(5000);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(mockLogger.warn).toHaveBeenCalledWith(
        "Redis unavailable during license fetch lock; skipping poll and fetching directly"
      );
      expect(license).toEqual({
        active: true,
        features: mockLicense.features,
        lastChecked: expect.any(Date),
        isPendingDowngrade: false,
        fallbackLevel: "live" as const,
        status: "active" as const,
      });
    });

    test("should poll and return cached value when another process holds the lock", async () => {
      vi.resetModules();
      vi.doMock("@/lib/env", () => ({
        env: {
          ENTERPRISE_LICENSE_KEY: "test-license-key",
          ENVIRONMENT: "production",

          FORMBRICKS_COM_URL: "https://app.formbricks.com",
          HTTPS_PROXY: undefined,
          HTTP_PROXY: undefined,
        },
      }));

      const { fetchLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      const mockLicense: TEnterpriseLicenseDetails = {
        status: "active",
        features: {
          isMultiOrgEnabled: true,
          contacts: true,
          workspaces: 10,
          whitelabel: true,
          removeBranding: true,
          twoFactorAuth: true,
          sso: true,
          saml: true,
          spamProtection: true,
          aiSmartTools: false,
          auditLogs: true,
          accessControl: true,
          quotas: true,
          feedbackDirectories: false,
          dashboards: false,
          workflows: false,
          dataRetention: false,
          creatives: false,
        },
      };

      // Lock held by another process (ok: true, data: false)
      mockCache.tryLock.mockResolvedValue({ ok: true, data: false });

      // First get returns cache miss, subsequent gets return the populated license
      let getCalls = 0;
      mockCache.get.mockImplementation(async (key: string) => {
        if (key.includes(":status")) {
          getCalls++;
          if (getCalls <= 1) return { ok: true, data: null };
          return { ok: true, data: { value: mockLicense } };
        }
        return { ok: true, data: null };
      });

      const result = await fetchLicense();

      expect(fetch).not.toHaveBeenCalled();
      expect(result).toEqual(mockLicense);
    });

    test("should fall back to direct fetch after poll timeout when lock is held", async () => {
      vi.resetModules();
      vi.doMock("@/lib/env", () => ({
        env: {
          ENTERPRISE_LICENSE_KEY: "test-license-key",
          ENVIRONMENT: "production",

          FORMBRICKS_COM_URL: "https://app.formbricks.com",
          HTTPS_PROXY: undefined,
          HTTP_PROXY: undefined,
        },
      }));

      const { fetchLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      const mockLicense: TEnterpriseLicenseDetails = {
        status: "active",
        features: {
          isMultiOrgEnabled: true,
          contacts: true,
          workspaces: 10,
          whitelabel: true,
          removeBranding: true,
          twoFactorAuth: true,
          sso: true,
          saml: true,
          spamProtection: true,
          aiSmartTools: false,
          auditLogs: true,
          accessControl: true,
          quotas: true,
          feedbackDirectories: false,
          dashboards: false,
          workflows: false,
          dataRetention: false,
          creatives: false,
        },
      };

      // Lock held, cache never gets populated
      mockCache.tryLock.mockResolvedValue({ ok: true, data: false });
      mockCache.get.mockResolvedValue({ ok: true, data: null });
      mockCache.set.mockResolvedValue({ ok: true });

      fetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: mockLicense }),
      });

      const result = await fetchLicense();

      expect(fetch).toHaveBeenCalledTimes(1);
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ pollMs: expect.any(Number) }),
        "License cache not populated by holder within poll window; fetching in this process"
      );
      expect(result).toEqual(mockLicense);
    });

    test("should log warning and use short TTL when lock acquired but fetch returns null", async () => {
      vi.resetModules();
      vi.doMock("@/lib/env", () => ({
        env: {
          ENTERPRISE_LICENSE_KEY: "test-license-key",
          ENVIRONMENT: "production",

          FORMBRICKS_COM_URL: "https://app.formbricks.com",
          HTTPS_PROXY: undefined,
          HTTP_PROXY: undefined,
        },
      }));

      const { fetchLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      mockCache.get.mockResolvedValue({ ok: true, data: null });
      mockCache.tryLock.mockResolvedValue({ ok: true, data: true });
      mockCache.set.mockResolvedValue({ ok: true });

      fetch.mockResolvedValueOnce({ ok: false, status: 500 });

      const result = await fetchLicense();

      expect(result).toBeNull();
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          ttlMinutes: expect.any(Number),
          timestamp: expect.any(String),
        }),
        "License fetch failed, caching null result with short TTL for faster retry"
      );
      expect(mockCache.set).toHaveBeenCalledWith(
        expect.stringContaining("fb:license:"),
        { value: null },
        10 * 60 * 1000
      );
    });

    test("should return null during build time (NEXT_PHASE = phase-production-build)", async () => {
      vi.resetModules();
      vi.doMock("@/lib/env", () => ({
        env: {
          ENTERPRISE_LICENSE_KEY: "test-license-key",
          ENVIRONMENT: "production",

          FORMBRICKS_COM_URL: "https://app.formbricks.com",
          HTTPS_PROXY: undefined,
          HTTP_PROXY: undefined,
        },
      }));

      process.env.NEXT_PHASE = "phase-production-build";

      const { fetchLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      const result = await fetchLicense();

      expect(result).toBeNull();
      expect(fetch).not.toHaveBeenCalled();
      expect(mockCache.get).not.toHaveBeenCalled();
    });

    test("should return null after poll timeout when fallback fetch also fails", async () => {
      vi.resetModules();
      vi.doMock("@/lib/env", () => ({
        env: {
          ENTERPRISE_LICENSE_KEY: "test-license-key",
          ENVIRONMENT: "production",

          FORMBRICKS_COM_URL: "https://app.formbricks.com",
          HTTPS_PROXY: undefined,
          HTTP_PROXY: undefined,
        },
      }));

      const { fetchLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      mockCache.tryLock.mockResolvedValue({ ok: true, data: false });
      mockCache.get.mockResolvedValue({ ok: true, data: null });
      mockCache.set.mockResolvedValue({ ok: true });

      fetch.mockResolvedValueOnce({ ok: false, status: 500 });

      const result = await fetchLicense();

      expect(result).toBeNull();
      expect(mockCache.set).toHaveBeenCalledWith(
        expect.stringContaining("fb:license:"),
        { value: null },
        10 * 60 * 1000
      );
    });
  });

  describe("getLicenseFeatures", () => {
    test("should return features if license is active", async () => {
      vi.resetModules();
      vi.stubGlobal("window", undefined);
      // Mock cache hit for fetchLicense (get returns wrapped license)
      const activeLicenseDetails = {
        status: "active" as const,
        features: {
          isMultiOrgEnabled: true,
          contacts: true,
          workspaces: 5,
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
        },
      };
      mockCache.get.mockImplementation(async (key: string) => {
        if (key.includes(":previous_result")) {
          return { ok: true, data: null };
        }
        if (key.includes(":status")) {
          return { ok: true, data: { value: activeLicenseDetails } };
        }
        return { ok: true, data: null };
      });

      const { getLicenseFeatures } = await import("./license");
      const features = await getLicenseFeatures();
      expect(features).toEqual({
        isMultiOrgEnabled: true,
        contacts: true,
        workspaces: 5,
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
      });
    });

    test("should return null if license is inactive", async () => {
      const { getLicenseFeatures } = await import("./license");

      // Mock cache hit with expired license wrapped in { value: ... }
      mockCache.get.mockImplementation(async (key: string) => {
        if (key.includes(":previous_result")) {
          return { ok: true, data: null };
        }
        if (key.includes(":status")) {
          return {
            ok: true,
            data: {
              value: {
                status: "expired",
                features: {
                  isMultiOrgEnabled: false,
                  workspaces: 3,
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
              },
            },
          };
        }
        return { ok: true, data: null };
      });

      const features = await getLicenseFeatures();
      expect(features).toBeNull();
    });

    test("should return null if getEnterpriseLicense throws", async () => {
      const { getLicenseFeatures } = await import("./license");

      // Mock cache.get to throw so getEnterpriseLicense fails
      mockCache.get.mockRejectedValue(new Error("Cache error"));

      const features = await getLicenseFeatures();
      expect(features).toBeNull();
    });
  });

  describe("Cache Key Generation", () => {
    beforeEach(() => {
      vi.resetAllMocks();
      mockCache.get.mockReset();
      mockCache.set.mockReset();
      mockCache.del.mockReset();
      mockCache.exists.mockReset();
      vi.resetModules();
    });

    test("should use 'browser' as cache key in browser environment", async () => {
      vi.stubGlobal("window", {});

      // Ensure env has license key (previous "no-license" test may have poisoned env)
      vi.doMock("@/lib/env", () => ({
        env: {
          ENTERPRISE_LICENSE_KEY: "test-license-key",
          ENVIRONMENT: "production",

          FORMBRICKS_COM_URL: "https://app.formbricks.com",
          HTTPS_PROXY: undefined,
          HTTP_PROXY: undefined,
        },
      }));

      // Cache miss so fetch runs; mock get for cache check
      mockCache.get.mockResolvedValue({ ok: true, data: null });

      const fetch = global.fetch as Mock;
      fetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            status: "active",
            features: {
              isMultiOrgEnabled: true,
              workspaces: 5,
              twoFactorAuth: true,
              sso: true,
              whitelabel: true,
              removeBranding: true,
              contacts: true,
              aiSmartTools: true,
              saml: true,
              spamProtection: true,
              auditLogs: true,
              accessControl: true,
              quotas: true,
            },
          },
        }),
      });

      const { getEnterpriseLicense } = await import("./license");
      await getEnterpriseLicense();
      expect(mockCache.get).toHaveBeenCalledWith(expect.stringContaining("fb:license:browser:status"));
    });

    test("should use 'no-license' as cache key when ENTERPRISE_LICENSE_KEY is not set", async () => {
      vi.resetModules();
      vi.stubGlobal("window", undefined);
      vi.doMock("@/lib/env", () => ({
        env: {
          ENTERPRISE_LICENSE_KEY: undefined,

          FORMBRICKS_COM_URL: "https://app.formbricks.com",
          HTTPS_PROXY: undefined,
          HTTP_PROXY: undefined,
        },
      }));
      const { getEnterpriseLicense } = await import("./license");
      await getEnterpriseLicense();
      // The cache should NOT be accessed if there is no license key
      expect(mockCache.get).not.toHaveBeenCalled();
      expect(mockCache.exists).not.toHaveBeenCalled();
    });

    test("should use hashed license key as cache key when ENTERPRISE_LICENSE_KEY is set", async () => {
      vi.resetModules();
      const testLicenseKey = "test-license-key";
      vi.stubGlobal("window", undefined);

      // Ensure env has license key (restore after "no-license" test)
      vi.doMock("@/lib/env", () => ({
        env: {
          ENTERPRISE_LICENSE_KEY: testLicenseKey,
          ENVIRONMENT: "production",

          FORMBRICKS_COM_URL: "https://app.formbricks.com",
          HTTPS_PROXY: undefined,
          HTTP_PROXY: undefined,
        },
      }));

      mockCache.get.mockResolvedValue({ ok: true, data: null });

      const fetch = global.fetch as Mock;
      fetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            status: "active",
            features: {
              isMultiOrgEnabled: true,
              workspaces: 5,
              twoFactorAuth: true,
              sso: true,
              whitelabel: true,
              removeBranding: true,
              contacts: true,
              aiSmartTools: true,
              saml: true,
              spamProtection: true,
              auditLogs: true,
              accessControl: true,
              quotas: true,
            },
          },
        }),
      });

      const { hashString } = await import("@/lib/hash-string");
      const expectedHash = hashString(testLicenseKey);
      const { getEnterpriseLicense } = await import("./license");
      await getEnterpriseLicense();
      expect(mockCache.get).toHaveBeenCalledWith(
        expect.stringContaining(`fb:license:${expectedHash}:status`)
      );
    });
  });

  describe("Error and Warning Logging", () => {
    beforeEach(() => {
      vi.resetModules();
    });

    test("should log warning when setPreviousResult cache.set fails (line 176-178)", async () => {
      const { getEnterpriseLicense } = await import("./license");

      const mockFetchedLicenseDetails: TEnterpriseLicenseDetails = {
        status: "active",
        features: {
          isMultiOrgEnabled: true,
          contacts: true,
          workspaces: 10,
          whitelabel: true,
          removeBranding: true,
          twoFactorAuth: true,
          sso: true,
          saml: true,
          spamProtection: true,
          aiSmartTools: false,
          auditLogs: true,
          accessControl: true,
          quotas: true,
          feedbackDirectories: false,
          dashboards: false,
          workflows: false,
          dataRetention: false,
          creatives: false,
        },
      };

      // Cache hit - fetchLicense returns wrapped cached license
      mockCache.get.mockImplementation(async (key: string) => {
        if (key.includes(":previous_result")) {
          return { ok: true, data: null };
        }
        if (key.includes(":status")) {
          return { ok: true, data: { value: mockFetchedLicenseDetails } };
        }
        return { ok: true, data: null };
      });

      // cache.set fails when setPreviousResult tries to save (called for previous_result key)
      mockCache.set.mockResolvedValue({
        ok: false,
        error: new Error("Redis connection failed"),
      });

      await getEnterpriseLicense();

      expect(mockLogger.warn).toHaveBeenCalledWith(
        { error: new Error("Redis connection failed") },
        "Failed to cache previous result"
      );
    });

    test("should log error when trackApiError is called (line 196-203)", async () => {
      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      // Cache miss -> fetch returns 500
      const mockStatus = 500;
      fetch.mockResolvedValueOnce({
        ok: false,
        status: mockStatus,
        json: async () => ({ error: "Internal Server Error" }),
      });

      await getEnterpriseLicense();

      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.objectContaining({
          status: mockStatus,
          code: "API_ERROR",
          timestamp: expect.any(String),
        }),
        expect.stringContaining("License API error:")
      );
    });

    test("should log error when trackApiError is called with different status codes (line 196-203)", async () => {
      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      // Cache miss -> fetch returns 403
      const mockStatus = 403;
      fetch.mockResolvedValueOnce({
        ok: false,
        status: mockStatus,
        json: async () => ({ error: "Forbidden" }),
      });

      await getEnterpriseLicense();

      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.objectContaining({
          status: mockStatus,
          code: "API_ERROR",
          timestamp: expect.any(String),
        }),
        expect.stringContaining("License API error:")
      );
    });

    test("should log info when trackFallbackUsage is called during grace period", async () => {
      const { getEnterpriseLicense } = await import("./license");
      const fetch = global.fetch as Mock;

      const previousTime = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000); // 1 day ago
      const mockPreviousResult = {
        active: true,
        features: { removeBranding: true, workspaces: 5 },
        lastChecked: previousTime,
        version: 1,
      };

      mockCache.get.mockImplementation(async (key: string) => {
        if (key.includes(":previous_result")) {
          return { ok: true, data: mockPreviousResult };
        }
        return { ok: true, data: null };
      });

      fetch.mockResolvedValueOnce({ ok: false, status: 500 });

      await getEnterpriseLicense();

      expect(mockLogger.info).toHaveBeenCalledWith(
        expect.objectContaining({
          fallbackLevel: "grace",
          timestamp: expect.any(String),
        }),
        expect.stringContaining("Using license fallback level: grace")
      );
    });
  });

  describe("computeFreshLicenseState", () => {
    const mockActiveLicenseDetails: TEnterpriseLicenseDetails = {
      status: "active",
      features: {
        isMultiOrgEnabled: true,
        contacts: true,
        workspaces: 10,
        whitelabel: true,
        removeBranding: true,
        twoFactorAuth: true,
        sso: true,
        saml: true,
        spamProtection: true,
        aiSmartTools: false,
        auditLogs: true,
        accessControl: true,
        quotas: true,
        feedbackDirectories: false,
        dashboards: false,
        workflows: false,
        dataRetention: false,
        creatives: false,
      },
    };

    beforeEach(() => {
      vi.resetModules();
      vi.resetAllMocks();
      mockCache.get.mockResolvedValue({ ok: true, data: null });
      mockCache.exists.mockResolvedValue({ ok: true, data: false });
      mockCache.set.mockResolvedValue({ ok: true });
    });

    test("should return active license state from pre-fetched active license without calling fetch", async () => {
      const { computeFreshLicenseState } = await import("./license");
      const fetch = global.fetch as Mock;

      const result = await computeFreshLicenseState(mockActiveLicenseDetails);

      expect(result).toEqual({
        active: true,
        features: mockActiveLicenseDetails.features,
        lastChecked: expect.any(Date),
        isPendingDowngrade: false,
        fallbackLevel: "live",
        status: "active",
      });
      // Must not call the license API — the data was passed in directly
      expect(fetch).not.toHaveBeenCalled();
    });

    test("should apply grace period fallback when freshLicense is null and previous result exists within grace", async () => {
      const previousTime = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000); // 1 day ago
      const mockPreviousResult = {
        active: true,
        features: { removeBranding: true, workspaces: 5 },
        lastChecked: previousTime,
      };

      mockCache.get.mockImplementation(async (key: string) => {
        if (key.includes(":previous_result")) {
          return { ok: true, data: mockPreviousResult };
        }
        return { ok: true, data: null };
      });

      const { computeFreshLicenseState } = await import("./license");
      const fetch = global.fetch as Mock;

      const result = await computeFreshLicenseState(null);

      expect(result).toEqual({
        active: true,
        features: mockPreviousResult.features,
        lastChecked: previousTime,
        isPendingDowngrade: true,
        fallbackLevel: "grace",
        status: "unreachable",
      });
      expect(fetch).not.toHaveBeenCalled();
    });

    test("should return inactive default when freshLicense is null and no previous result", async () => {
      const { computeFreshLicenseState } = await import("./license");
      const fetch = global.fetch as Mock;

      const result = await computeFreshLicenseState(null);

      expect(result).toEqual({
        active: false,
        features: expect.objectContaining({
          isMultiOrgEnabled: false,
          workspaces: 1,
        }),
        lastChecked: expect.any(Date),
        isPendingDowngrade: false,
        fallbackLevel: "default",
        status: "unreachable",
      });
      expect(fetch).not.toHaveBeenCalled();
    });

    test("should return expired state when freshLicense has expired status", async () => {
      const expiredLicense: TEnterpriseLicenseDetails = {
        status: "expired",
        features: mockActiveLicenseDetails.features,
      };

      const { computeFreshLicenseState } = await import("./license");

      const result = await computeFreshLicenseState(expiredLicense);

      expect(result).toEqual({
        active: false,
        features: expect.objectContaining({
          isMultiOrgEnabled: false,
          workspaces: 1,
        }),
        lastChecked: expect.any(Date),
        isPendingDowngrade: false,
        fallbackLevel: "default",
        status: "expired",
      });
    });
  });

  describe("clearLicenseCache", () => {
    test("should clear memory cache and delete FETCH_LICENSE_CACHE_KEY", async () => {
      const { clearLicenseCache, getEnterpriseLicense } = await import("./license");
      const activeLicense = {
        status: "active" as const,
        features: {
          isMultiOrgEnabled: true,
          workspaces: 5,
          twoFactorAuth: true,
          sso: true,
          whitelabel: true,
          removeBranding: true,
          contacts: true,
          aiSmartTools: true,
          saml: true,
          spamProtection: true,
          auditLogs: true,
          accessControl: true,
          quotas: true,
        },
      };
      mockCache.get.mockImplementation(async (key: string) => {
        if (key.includes(":previous_result")) return { ok: true, data: null };
        if (key.includes(":status")) return { ok: true, data: { value: activeLicense } };
        return { ok: true, data: null };
      });
      mockCache.del.mockResolvedValue({ ok: true });

      await getEnterpriseLicense();
      await clearLicenseCache();

      expect(mockCache.del).toHaveBeenCalledWith(
        expect.arrayContaining([expect.stringContaining("fb:license:")])
      );
    });

    test("should log warning when cache.del fails", async () => {
      const { clearLicenseCache } = await import("./license");
      mockCache.del.mockResolvedValue({ ok: false, error: new Error("Redis error") });

      await clearLicenseCache();

      expect(mockLogger.warn).toHaveBeenCalledWith(
        { error: new Error("Redis error") },
        "Failed to delete license cache"
      );
    });
  });

  // ENG-7563: the one reading of a license-server rejection, shared by the regular check and the recheck.
  describe("handleLicenseRejection", () => {
    const activePrevious = {
      active: true,
      features: { removeBranding: true, workspaces: 5 },
      lastChecked: new Date(Date.now() - 60 * 60 * 1000),
    };

    test.each([
      [400, "invalid_license"],
      [403, "instance_mismatch"],
    ])("records an HTTP %i as %s on the license in grace", async (status, expected) => {
      const { handleLicenseRejection, LicenseApiError } = await import("./license");
      mockCache.get.mockImplementation(async (key: string) =>
        key.includes(":previous_result") ? { ok: true, data: activePrevious } : { ok: true, data: null }
      );
      mockCache.set.mockResolvedValue({ ok: true });

      expect(await handleLicenseRejection(new LicenseApiError("refused", status))).toBe(expected);
      expect(mockCache.set).toHaveBeenCalledWith(
        expect.stringContaining(":previous_result"),
        expect.objectContaining({ active: true, lastRefusal: expected }),
        expect.any(Number)
      );
    });

    test.each([
      ["an HTTP 500", async () => new (await import("./license")).LicenseApiError("boom", 500)],
      ["a network error", async () => new TypeError("fetch failed")],
    ])("returns null and records nothing for %s", async (_label, makeError) => {
      const { handleLicenseRejection } = await import("./license");

      expect(await handleLicenseRejection(await makeError())).toBeNull();
      expect(mockCache.set).not.toHaveBeenCalled();
    });
  });

  describe("fetchLicenseFresh", () => {
    test("should fetch directly from server without using cache", async () => {
      const { fetchLicenseFresh } = await import("./license");
      const fetch = global.fetch as Mock;

      mockCache.get.mockResolvedValue({ ok: true, data: null });
      fetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            status: "active",
            features: {
              isMultiOrgEnabled: true,
              workspaces: 5,
              twoFactorAuth: true,
              sso: true,
              whitelabel: true,
              removeBranding: true,
              contacts: true,
              aiSmartTools: true,
              saml: true,
              spamProtection: true,
              auditLogs: true,
              accessControl: true,
              quotas: true,
            },
          },
        }),
      });

      const result = await fetchLicenseFresh();

      expect(result).toEqual(
        expect.objectContaining({
          status: "active",
          features: expect.objectContaining({ workspaces: 5 }),
        })
      );
      expect(fetch).toHaveBeenCalled();
      expect(mockCache.get).not.toHaveBeenCalled();
    });

    test("counts responses and loads the instance id once across retryable failures", async () => {
      vi.useFakeTimers();
      try {
        const { fetchLicenseFresh } = await import("./license");
        const fetch = global.fetch as Mock;
        vi.mocked(prisma.response.count).mockResolvedValue(4242);

        fetch
          .mockResolvedValueOnce({ ok: false, status: 503 })
          .mockResolvedValueOnce({ ok: false, status: 429 })
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              data: {
                status: "active",
                features: mockFetchedLicenseDetailsFeatures,
              },
            }),
          });

        const resultPromise = fetchLicenseFresh();
        await vi.runAllTimersAsync();
        const result = await resultPromise;

        expect(result).toEqual(expect.objectContaining({ status: "active" }));
        expect(fetch).toHaveBeenCalledTimes(3);
        expect(prisma.response.count).toHaveBeenCalledTimes(1);
        expect(getInstanceId).toHaveBeenCalledTimes(1);

        const expectedBody = {
          licenseKey: "test-license-key",
          usage: { responseCount: 4242 },
          instanceId: "test-hashed-instance-id",
        };
        for (const [, init] of fetch.mock.calls as [string, RequestInit][]) {
          expect(typeof init.body).toBe("string");
          expect(JSON.parse(init.body as string)).toEqual(expectedBody);
        }
      } finally {
        vi.useRealTimers();
      }
    });

    test("returns null without calling the license server when no instance id exists", async () => {
      const { fetchLicenseFresh } = await import("./license");
      vi.mocked(getInstanceId).mockResolvedValue(null);

      const result = await fetchLicenseFresh();

      expect(result).toBeNull();
      expect(global.fetch).not.toHaveBeenCalled();
    });

    test("warns when loading the response count takes over a second", async () => {
      const { fetchLicenseFresh } = await import("./license");
      vi.mocked(prisma.response.count).mockResolvedValue(7);
      const dateNow = vi.spyOn(Date, "now").mockReturnValueOnce(0).mockReturnValueOnce(1500);
      (global.fetch as Mock).mockResolvedValueOnce({ ok: false, status: 500 });

      try {
        await fetchLicenseFresh();
      } finally {
        dateNow.mockRestore();
      }

      expect(mockLogger.warn).toHaveBeenCalledWith(
        { duration: 1500, responseCount: 7 },
        "Slow license check prerequisite data fetching (DB count)"
      );
    });
  });

  describe("Environment-based endpoint selection", () => {
    test("should use staging endpoint when ENVIRONMENT is staging", async () => {
      vi.resetModules();
      vi.doMock("@/lib/env", () => ({
        env: {
          ENTERPRISE_LICENSE_KEY: "test-license-key",
          ENVIRONMENT: "staging",
          HTTPS_PROXY: undefined,
          HTTP_PROXY: undefined,
        },
      }));

      const fetch = global.fetch as Mock;

      // Cache miss so fetchLicense fetches from server
      mockCache.get.mockResolvedValue({ ok: true, data: null });
      mockCache.exists.mockResolvedValue({ ok: true, data: false });

      fetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            status: "active",
            features: {
              isMultiOrgEnabled: true,
              workspaces: 5,
              twoFactorAuth: true,
              sso: true,
              whitelabel: true,
              removeBranding: true,
              contacts: true,
              aiSmartTools: true,
              saml: true,
              spamProtection: true,
              auditLogs: true,
              accessControl: true,
              quotas: true,
            },
          },
        }),
      });

      // Re-import the module to apply the new mock
      const { fetchLicense } = await import("./license");
      await fetchLicense();

      // Verify the staging endpoint was called
      expect(fetch).toHaveBeenCalledWith(
        "https://staging.ee.formbricks.com/api/licenses/check",
        expect.objectContaining({
          method: "POST",
          headers: { "Content-Type": "application/json" },
        })
      );
    });

    // The decision itself is proven in license-server-url.test.ts; these pin that the check uses it.
    // crypto is mocked globally, so a readable stand-in shows what the cache identifier is built from.
    const REAL_SERVER_STATUS_KEY = "fb:license:hash(test-license-key):status";
    const importLicenseWithEnv = async (env: Record<string, string | undefined>) => {
      vi.resetModules();
      vi.doMock("@/lib/env", () => ({
        env: { ENTERPRISE_LICENSE_KEY: "test-license-key", ENVIRONMENT: "production", ...env },
      }));
      vi.doMock("@/lib/hash-string", () => ({ hashString: (value: string) => `hash(${value})` }));
      (global.fetch as Mock).mockResolvedValueOnce({ ok: false, status: 500 });
      return import("./license");
    };

    test("checks against a loopback ENTERPRISE_LICENSE_SERVER_URL in development, in its own cache slots", async () => {
      const { fetchLicense, getCacheKeys } = await importLicenseWithEnv({
        NODE_ENV: "development",
        ENTERPRISE_LICENSE_SERVER_URL: "http://localhost:8080",
      });

      await fetchLicense();

      expect(global.fetch).toHaveBeenCalledWith(
        "http://localhost:8080/api/licenses/check",
        expect.objectContaining({ method: "POST" })
      );
      expect(getCacheKeys().FETCH_LICENSE_CACHE_KEY).toBe(
        "fb:license:hash(test-license-key@http://localhost:8080):status"
      );
    });

    test("ignores ENTERPRISE_LICENSE_SERVER_URL in production and warns about it", async () => {
      const { fetchLicense, getCacheKeys } = await importLicenseWithEnv({
        NODE_ENV: "production",
        ENTERPRISE_LICENSE_SERVER_URL: "http://localhost:8080",
      });

      await fetchLicense();

      expect(global.fetch).toHaveBeenCalledWith(
        "https://ee.formbricks.com/api/licenses/check",
        expect.objectContaining({ method: "POST" })
      );
      expect(getCacheKeys().FETCH_LICENSE_CACHE_KEY).toBe(REAL_SERVER_STATUS_KEY);
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining("ENTERPRISE_LICENSE_SERVER_URL is ignored")
      );
    });
  });
});

describe("getPendingDowngradeSchedule", () => {
  // The banner used to derive both of these itself, from `Date.now()` during render and from its
  // own copy of the 3-day constant (ENG-2366). Pinning them here is what keeps the window tied to
  // GRACE_PERIOD_MS instead of drifting back to a hand-written literal.
  const lastChecked = new Date("2026-01-10T00:00:00.000Z");

  afterEach(() => {
    vi.useRealTimers();
  });

  test("schedules the downgrade exactly one grace period after the last successful check", async () => {
    const { getPendingDowngradeSchedule, GRACE_PERIOD_MS } = await import("./license");

    expect(getPendingDowngradeSchedule(lastChecked).scheduledDowngradeDate.getTime()).toBe(
      lastChecked.getTime() + GRACE_PERIOD_MS
    );
  });

  test("is within the grace period while the window is still open", async () => {
    const { getPendingDowngradeSchedule, GRACE_PERIOD_MS } = await import("./license");
    vi.useFakeTimers();
    vi.setSystemTime(new Date(lastChecked.getTime() + GRACE_PERIOD_MS - 1));

    expect(getPendingDowngradeSchedule(lastChecked).isWithinGracePeriod).toBe(true);
  });

  test("is outside the grace period once the window has elapsed", async () => {
    const { getPendingDowngradeSchedule, GRACE_PERIOD_MS } = await import("./license");
    vi.useFakeTimers();
    vi.setSystemTime(new Date(lastChecked.getTime() + GRACE_PERIOD_MS));

    expect(getPendingDowngradeSchedule(lastChecked).isWithinGracePeriod).toBe(false);
  });

  test("returns the same scheduled date no matter when it is called", async () => {
    const { getPendingDowngradeSchedule, GRACE_PERIOD_MS } = await import("./license");
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-06-01T00:00:00.000Z"));

    // Same input, same output whenever it runs — the property the banner lost by reading the clock
    // during render, where the server pass and hydration could disagree.
    expect(getPendingDowngradeSchedule(lastChecked).scheduledDowngradeDate.toISOString()).toBe(
      new Date(lastChecked.getTime() + GRACE_PERIOD_MS).toISOString()
    );
  });
});
