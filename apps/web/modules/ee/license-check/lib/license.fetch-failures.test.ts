import { mockCache, mockLogger } from "./__mocks__/license-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Mock } from "vitest";
import { prisma } from "@formbricks/database";
import { getInstanceId, getInstanceInfo } from "@/lib/instance";
import {
  TEnterpriseLicenseDetails,
  TEnterpriseLicenseFeatures,
} from "@/modules/ee/license-check/types/enterprise-license";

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
        json: () => Promise.resolve({ data: mockLicense }),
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
      mockCache.get.mockImplementation((key: string) => {
        if (key.includes(":status")) {
          getCalls++;
          if (getCalls <= 1) return Promise.resolve({ ok: true, data: null });
          return Promise.resolve({ ok: true, data: { value: mockLicense } });
        }
        return Promise.resolve({ ok: true, data: null });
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
        json: () => Promise.resolve({ data: mockLicense }),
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
});
