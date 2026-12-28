import "@/lib/__mocks__/database";
import type { NextRequest } from "next/server";
import { vi } from "vitest";

const { mockGetProxySession, mockIsPublicDomainConfigured, mockIsRequestFromPublicDomain } = vi.hoisted(
  () => ({
    mockGetProxySession: vi.fn(),
    mockIsPublicDomainConfigured: vi.fn(),
    mockIsRequestFromPublicDomain: vi.fn(),
  })
);

vi.mock("@/modules/auth/lib/proxy-session", () => ({
  getProxySession: mockGetProxySession,
  getSessionTokenFromRequest: ({ cookies }: NextRequest) =>
    cookies.get("formbricks.session_token")?.value ?? null,
}));

vi.mock("@/app/middleware/domain-utils", () => ({
  isPublicDomainConfigured: mockIsPublicDomainConfigured,
  isRequestFromPublicDomain: mockIsRequestFromPublicDomain,
}));

vi.mock("@/app/middleware/endpoint-validator", () => ({
  isAuthProtectedRoute: (url: string) => url.startsWith("/environments"),
  isRouteAllowedForDomain: vi.fn(() => true),
}));

vi.mock("@/lib/constants", () => ({
  TRUSTED_PROXY_HOP_COUNT: 1,
  WEBAPP_URL: "http://localhost:3000",
  // What lib/csp/request-csp.ts reads: a production instance with no optional integrations.
  E2E_TESTING: false,
  FORMBRICKS_APP_URL: "https://app.formbricks.com",
  IS_DEVELOPMENT: false,
  IS_FORMBRICKS_CLOUD: false,
  IS_FORMBRICKS_SURVEYS_CONFIGURED: false,
  IS_PRODUCTION: true,
  S3_BUCKET_NAME: undefined,
  S3_ENDPOINT_URL: undefined,
  S3_FORCE_PATH_STYLE: false,
  S3_REGION: undefined,
  SENTRY_DSN: undefined,
}));

vi.mock("@/lib/utils/url", () => ({
  getValidatedCallbackUrl: (url: string | null, webAppUrl: string) => {
    if (!url) {
      return null;
    }

    try {
      const parsedWebAppUrl = new URL(webAppUrl);
      const parsedUrl = new URL(url, parsedWebAppUrl.origin);
      return parsedUrl.origin === parsedWebAppUrl.origin ? parsedUrl.toString() : null;
    } catch {
      return null;
    }
  },
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

export const resetProxyMocks = () => {
  vi.clearAllMocks();
  mockIsPublicDomainConfigured.mockReturnValue(false);
  mockIsRequestFromPublicDomain.mockReturnValue(false);
};

export { mockGetProxySession, mockIsPublicDomainConfigured, mockIsRequestFromPublicDomain };
