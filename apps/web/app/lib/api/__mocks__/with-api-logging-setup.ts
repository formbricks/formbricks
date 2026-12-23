import { NextRequest } from "next/server";
import { vi } from "vitest";
import { TAuthenticationApiKey } from "@formbricks/types/auth";
import { AuthenticationMethod } from "@/app/middleware/endpoint-validator";

export const AuthMethod = {
  ApiKey: "apiKey" as AuthenticationMethod,
  Session: "session" as AuthenticationMethod,
  Both: "both" as AuthenticationMethod,
  None: "none" as AuthenticationMethod,
} as const;

vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  __esModule: true,
  // Resolves like the real one: the wrapper chains .catch onto it
  queueAuditEvent: vi.fn(() => Promise.resolve()),
}));

vi.mock("@sentry/nextjs", () => ({
  captureException: vi.fn(),
  withScope: vi.fn(),
}));

export const mockContextualLoggerError = vi.fn();
const mockContextualLoggerWarn = vi.fn();
const mockContextualLoggerInfo = vi.fn();
export const V1_MANAGEMENT_SURVEYS_URL = "https://api.test/api/v1/management/surveys";

vi.mock("@formbricks/logger", () => {
  const mockWithContextInstance = vi.fn(() => ({
    error: mockContextualLoggerError,
    warn: mockContextualLoggerWarn,
    info: mockContextualLoggerInfo,
  }));
  return {
    logger: {
      withContext: mockWithContextInstance,
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
    },
  };
});

vi.mock("@/app/api/v1/auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/modules/auth/lib/session", () => ({
  getSession: vi.fn(),
}));

vi.mock("@/app/middleware/endpoint-validator", async () => {
  const original = await vi.importActual("@/app/middleware/endpoint-validator");
  return {
    ...original,
    isClientSideApiRoute: vi.fn().mockReturnValue({ isClientSideApi: false, isRateLimited: true }),
    isManagementApiRoute: vi.fn().mockReturnValue({ isManagementApi: false, authenticationMethod: "apiKey" }),
    isIntegrationRoute: vi.fn().mockReturnValue(false),
  };
});

vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyClientRateLimit: vi.fn(),
  applyIPRateLimit: vi.fn(),
  applyRateLimit: vi.fn(),
}));

vi.mock("@/modules/core/rate-limit/rate-limit-configs", () => ({
  rateLimitConfigs: {
    api: {
      client: { windowMs: 60000, max: 100 },
      clientEnvironment: { windowMs: 60000, max: 1000 },
      v1: { windowMs: 60000, max: 1000 },
    },
  },
}));

export function createMockRequest({
  method = "GET",
  url = "https://api.test/endpoint",
  headers = new Map<string, string>(),
} = {}) {
  const parsedUrl = url.startsWith("/") ? new URL(url, "http://localhost:3000") : new URL(url);

  return {
    method,
    url,
    headers: {
      // `Headers.get` answers null, not undefined, for a missing header.
      get: (key: string) => headers.get(key) ?? null,
    },
    nextUrl: {
      pathname: parsedUrl.pathname,
    },
  } as unknown as NextRequest;
}

export const mockApiAuthentication = {
  type: "apiKey" as const,
  workspacePermissions: [],
  apiKeyId: "api-key-1",
  organizationId: "org-1",
  organizationAccess: "all" as const,
} as unknown as TAuthenticationApiKey;

export const resetWithApiLoggingMocks = () => {
  vi.resetModules();

  vi.doMock("@/lib/constants", () => ({
    AUDIT_LOG_ENABLED: true,
    IS_PRODUCTION: true,
    SENTRY_DSN: "dsn",
    ENCRYPTION_KEY: "test-key",
    REDIS_URL: "redis://localhost:6379",
    ENVOY_RATE_LIMITING_ENABLED: true,
    WEBAPP_URL: "https://app.test",
    AUTH_TRUSTED_ORIGINS: ["https://app.test"],
    BETTER_AUTH_ENV_TRUSTED_ORIGINS: [],
  }));

  vi.clearAllMocks();
};
