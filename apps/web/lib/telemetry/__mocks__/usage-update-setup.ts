import { vi } from "vitest";

// Mock dependencies
vi.mock("@formbricks/cache", () => ({
  getCacheService: vi.fn(),
  createCacheKey: {
    custom: vi.fn((_namespace: string, key: string) => key),
  },
}));
vi.mock("@formbricks/database", () => ({
  prisma: {
    organization: {
      findFirst: vi.fn(),
      count: vi.fn(),
    },
    user: { count: vi.fn() },
    team: { count: vi.fn() },
    workspace: { count: vi.fn() },
    survey: { count: vi.fn() },
    response: {
      count: vi.fn(),
      findFirst: vi.fn(),
    },
    display: { count: vi.fn() },
    contact: { count: vi.fn() },
    segment: { count: vi.fn() },
    integration: { findMany: vi.fn() },
    account: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));
vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  },
}));
vi.mock("@/lib/env", () => ({
  env: {
    SMTP_HOST: "smtp.example.com",
    S3_BUCKET_NAME: "my-bucket",
    PROMETHEUS_ENABLED: true,
    RECAPTCHA_SITE_KEY: "site-key",
    RECAPTCHA_SECRET_KEY: "secret-key",
    GITHUB_ID: "github-id",
    SAML_DATABASE_URL: "postgresql://saml.example.com/formbricks",
    ENTERPRISE_LICENSE_KEY: "test-license-key",
  },
}));
vi.mock("@/lib/constants", () => ({
  E2E_TESTING: false,
  IS_DEVELOPMENT: false,
  TELEMETRY_DISABLED: false,
}));
vi.mock("@/lib/hash-string", () => ({
  hashString: vi.fn((s: string) => `hashed-${s}`),
}));
vi.mock("@/modules/ee/license-check/lib/license", () => ({
  getEnterpriseLicense: vi.fn(),
}));
// A sentinel rather than a real ProxyAgent: the test only has to prove the shared dispatcher reaches
// the fetch call, which is what a proxied self-hoster's usage update depends on.
const { proxyDispatcherSentinel } = vi.hoisted(() => ({
  proxyDispatcherSentinel: { kind: "proxy-dispatcher" },
}));
vi.mock("@/lib/proxy-dispatcher", () => ({ proxyDispatcher: proxyDispatcherSentinel }));

// Mock fetch
export const fetchMock = vi.fn();
globalThis.fetch = fetchMock;

export const mockCacheService = {
  get: vi.fn(),
  set: vi.fn(),
  tryLock: vi.fn(),
  del: vi.fn(),
};

export { proxyDispatcherSentinel };
