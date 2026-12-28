import { vi } from "vitest";
import { type CacheService, getCacheService } from "@formbricks/cache";
import { prisma } from "@formbricks/database";
import { IntegrationType } from "@formbricks/database/prisma";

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

export const resetUsageUpdateMocks = () => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  // Set a fixed time far in the past to ensure we can always send telemetry
  vi.setSystemTime(new Date("2024-01-01T00:00:00.000Z"));

  // Setup default cache behavior
  vi.mocked(getCacheService).mockResolvedValue({
    ok: true,
    data: mockCacheService as unknown as CacheService,
  });
  mockCacheService.tryLock.mockResolvedValue({ ok: true, data: true }); // Lock acquired
  mockCacheService.del.mockResolvedValue({ ok: true, data: undefined });
  mockCacheService.get.mockResolvedValue({ ok: true, data: null }); // No last sent time
  mockCacheService.set.mockResolvedValue({ ok: true, data: undefined });

  // Setup default prisma behavior
  vi.mocked(prisma.organization.findFirst).mockResolvedValue({
    id: "org-123",
    createdAt: new Date("2023-01-01"),
  } as Awaited<ReturnType<typeof prisma.organization.findFirst>>);

  // Mock raw SQL query for counts (batched query)
  vi.mocked(prisma.$queryRaw).mockResolvedValue([
    {
      organizationCount: BigInt(1),
      userCount: BigInt(5),
      teamCount: BigInt(2),
      workspaceCount: BigInt(3),
      surveyCount: BigInt(10),
      inProgressSurveyCount: BigInt(4),
      completedSurveyCount: BigInt(6),
      responseCountAllTime: BigInt(100),
      responseCountSinceLastUpdate: BigInt(10),
      displayCount: BigInt(50),
      contactCount: BigInt(20),
      segmentCount: BigInt(4),
      newestResponseAt: new Date("2024-01-01T00:00:00.000Z"),
      workflowCount: BigInt(3),
      enabledWorkflowCount: BigInt(2),
      workflowRunCountSinceLastUpdate: BigInt(40),
      workflowRunFailedCountSinceLastUpdate: BigInt(4),
    },
  ] as Awaited<ReturnType<typeof prisma.$queryRaw>>);

  // Mock other queries
  vi.mocked(prisma.integration.findMany).mockResolvedValue([{ type: IntegrationType.notion }] as Awaited<
    ReturnType<typeof prisma.integration.findMany>
  >);
  vi.mocked(prisma.account.findMany, { partial: true, deep: true }).mockResolvedValue([
    { provider: "github" },
  ]);

  fetchMock.mockResolvedValue({ ok: true });
};

export { proxyDispatcherSentinel };
