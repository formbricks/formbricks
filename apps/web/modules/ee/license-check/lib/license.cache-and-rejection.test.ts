import {
  mockCache,
  mockFetchedLicenseDetailsFeatures,
  mockLicenseCache,
  mockLogger,
} from "./__mocks__/license-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Mock } from "vitest";
import { prisma } from "@formbricks/database";
import { getInstanceId, getInstanceInfo } from "@/lib/instance";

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
      mockLicenseCache({ license: activeLicense });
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
      mockLicenseCache({ previousResult: activePrevious });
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
      ["a network error", () => Promise.resolve(new TypeError("fetch failed"))],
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
        json: () =>
          Promise.resolve({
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
            json: () =>
              Promise.resolve({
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
        json: () =>
          Promise.resolve({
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
