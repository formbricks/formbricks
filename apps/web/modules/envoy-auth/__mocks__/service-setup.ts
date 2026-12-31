import { NextRequest } from "next/server";
import { vi } from "vitest";

const {
  mockApplyRateLimit,
  mockAuthenticateApiKeyFromHeaders,
  mockGetApiKeyFromHeaders,
  mockGetBearerTokenFromHeaders,
  mockGetProxySession,
  mockVerifyFeedbackRecordsGatewayToken,
  mockGetFeedbackDirectoryAuthContext,
  mockGetFeedbackRecordTenant,
  mockCan,
  mockUserFindUnique,
  mockGetIsFeedbackDirectoriesEnabled,
} = vi.hoisted(() => ({
  mockApplyRateLimit: vi.fn(),
  mockAuthenticateApiKeyFromHeaders: vi.fn(),
  mockGetApiKeyFromHeaders: vi.fn(),
  mockGetBearerTokenFromHeaders: vi.fn(),
  mockGetProxySession: vi.fn(),
  mockVerifyFeedbackRecordsGatewayToken: vi.fn(),
  mockGetFeedbackDirectoryAuthContext: vi.fn(),
  mockGetFeedbackRecordTenant: vi.fn(),
  mockCan: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockGetIsFeedbackDirectoriesEnabled: vi.fn(),
}));

vi.mock("@/modules/api/lib/api-key-auth", () => ({
  authenticateApiKeyFromHeaders: mockAuthenticateApiKeyFromHeaders,
  getApiKeyFromHeaders: mockGetApiKeyFromHeaders,
  getBearerTokenFromHeaders: mockGetBearerTokenFromHeaders,
}));

vi.mock("@/modules/auth/lib/proxy-session", () => ({
  getProxySessionFromCookieHeader: mockGetProxySession,
}));

vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: mockApplyRateLimit,
}));

vi.mock("@/lib/jwt", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/jwt")>();
  return {
    ...actual,
    verifyFeedbackRecordsGatewayToken: mockVerifyFeedbackRecordsGatewayToken,
  };
});

vi.mock("@formbricks/database", () => ({
  prisma: {
    user: {
      findUnique: mockUserFindUnique,
    },
  },
}));

vi.mock("@/modules/ee/feedback-directory/lib/feedback-directory", () => ({
  getFeedbackDirectoryAuthContext: mockGetFeedbackDirectoryAuthContext,
}));

vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsFeedbackDirectoriesEnabled: mockGetIsFeedbackDirectoriesEnabled,
}));

vi.mock("@/modules/hub/service", () => ({
  getFeedbackRecordTenant: mockGetFeedbackRecordTenant,
}));

vi.mock("@/lib/authorization", () => ({
  can: mockCan,
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

export const feedbackDirectoryId = "clxx1234567890123456789012";
export const feedbackRecordId = "0194d8a0-3d55-7ff4-9f62-8d02c3fbcfe8";

export const createRequest = (
  url: string,
  {
    method = "GET",
    headers = {},
    body,
  }: {
    method?: string;
    headers?: Record<string, string>;
    body?: BodyInit;
  } = {}
) =>
  new NextRequest(url, {
    method,
    headers,
    body,
  });

export const resetServiceMocks = () => {
  vi.resetAllMocks();
  mockApplyRateLimit.mockResolvedValue({ allowed: true });
  mockGetApiKeyFromHeaders.mockReturnValue(null);
  mockGetBearerTokenFromHeaders.mockReturnValue(null);
  mockAuthenticateApiKeyFromHeaders.mockResolvedValue(null);
  mockGetProxySession.mockResolvedValue(null);
  mockVerifyFeedbackRecordsGatewayToken.mockImplementation(() => {
    throw new Error("invalid token");
  });
  mockGetFeedbackDirectoryAuthContext.mockResolvedValue({
    organizationId: "org_1",
    workspaceIds: ["workspace_1"],
    isArchived: false,
  });
  mockGetFeedbackRecordTenant.mockResolvedValue({
    data: { tenantId: feedbackDirectoryId },
    error: null,
  });
  mockCan.mockResolvedValue(true);
  mockUserFindUnique.mockResolvedValue({ id: "user_1", isActive: true });
  mockGetIsFeedbackDirectoriesEnabled.mockResolvedValue(true);
};

export {
  mockApplyRateLimit,
  mockAuthenticateApiKeyFromHeaders,
  mockCan,
  mockGetApiKeyFromHeaders,
  mockGetBearerTokenFromHeaders,
  mockGetFeedbackDirectoryAuthContext,
  mockGetFeedbackRecordTenant,
  mockGetIsFeedbackDirectoriesEnabled,
  mockGetProxySession,
  mockUserFindUnique,
  mockVerifyFeedbackRecordsGatewayToken,
};
