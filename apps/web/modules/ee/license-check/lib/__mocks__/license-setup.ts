import { vi } from "vitest";
import { prisma } from "@formbricks/database";
import { getInstanceId, getInstanceInfo } from "@/lib/instance";
import {
  TEnterpriseLicenseDetails,
  TEnterpriseLicenseFeatures,
} from "@/modules/ee/license-check/types/enterprise-license";

// Hoisted so the memory-cache test in `license.test.ts` can flip NODE_ENV on the very object the module under
// test reads. getEnterpriseLicense skips its in-memory cache while NODE_ENV is "test", so license
// state cannot bleed between tests; dropping that key re-enables the cache silently.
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

export const mockCache = {
  get: vi.fn(),
  set: vi.fn(),
  del: vi.fn(),
  exists: vi.fn(),
  tryLock: vi.fn(),
  withCache: vi.fn(),
  getRedisClient: vi.fn(),
};

export const mockLicenseCache = ({
  previousResult,
  license,
}: {
  previousResult?: Record<string, unknown>;
  license?: { status: TEnterpriseLicenseDetails["status"]; features: Partial<TEnterpriseLicenseFeatures> };
}) => {
  mockCache.get.mockImplementation((key: string) => {
    if (key.includes(":previous_result")) return Promise.resolve({ ok: true, data: previousResult ?? null });
    if (key.includes(":status") && license) return Promise.resolve({ ok: true, data: { value: license } });
    return Promise.resolve({ ok: true, data: null });
  });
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

export const mockLogger = {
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
    // in this file, so the license server is never actually reached.
    E2E_TESTING: false,
    REVALIDATION_INTERVAL: 3600, // Example value
    ENTERPRISE_LICENSE_KEY: "test-license-key",
  };
});

// The full feature set a license server answer must carry to pass validation.
export const mockFetchedLicenseDetailsFeatures: TEnterpriseLicenseFeatures = {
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

export let originalProcessEnv: NodeJS.ProcessEnv;

export const resetLicenseMocks = () => {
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
};

export { envMock };
