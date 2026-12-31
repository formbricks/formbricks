import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import {
  type TGatewayRequestAuthorizer,
  authenticateGatewayRequest,
  authorizeGatewayRequest,
} from "./request";

const {
  mockApplyRateLimit,
  mockAuthenticateApiKeyFromHeaders,
  mockGetApiKeyFromHeaders,
  mockGetProxySession,
  mockUserFindUnique,
  mockLoggerWarn,
} = vi.hoisted(() => ({
  mockApplyRateLimit: vi.fn(),
  mockAuthenticateApiKeyFromHeaders: vi.fn(),
  mockGetApiKeyFromHeaders: vi.fn(),
  mockGetProxySession: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockLoggerWarn: vi.fn(),
}));

vi.mock("@/modules/api/lib/api-key-auth", () => ({
  authenticateApiKeyFromHeaders: mockAuthenticateApiKeyFromHeaders,
  getApiKeyFromHeaders: mockGetApiKeyFromHeaders,
}));

vi.mock("@/modules/auth/lib/proxy-session", () => ({
  getProxySessionFromCookieHeader: mockGetProxySession,
}));

vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: mockApplyRateLimit,
}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    user: {
      findUnique: mockUserFindUnique,
    },
  },
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: mockLoggerWarn,
    error: vi.fn(),
  },
}));

const SESSION_COOKIE_HEADER = "better-auth.session_token=signed-token.signature";

describe("authenticateGatewayRequest", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockGetApiKeyFromHeaders.mockReturnValue(null);
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue(null);
    mockGetProxySession.mockResolvedValue(null);
    mockUserFindUnique.mockResolvedValue({ id: "user_1", isActive: true });
  });

  test("logs and returns invalid when an explicit API key cannot be authenticated", async () => {
    mockGetApiKeyFromHeaders.mockReturnValue("fbk_invalid");

    const result = await authenticateGatewayRequest(new NextRequest("http://localhost/test"));

    expect(result).toEqual({ status: "invalid" });
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      { hasApiKey: true, reason: "invalid_api_key" },
      "Gateway authentication failed"
    );
  });

  test("logs and returns invalid when gateway token verification fails", async () => {
    const verifyError = new Error("invalid token");

    const result = await authenticateGatewayRequest(new NextRequest("http://localhost/test"), {
      getTokenFromHeaders: () => "header.payload.signature",
      verifyToken: () => {
        throw verifyError;
      },
    });

    expect(result).toEqual({ status: "invalid" });
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      {
        err: { errName: "Error", errStack: expect.any(String) },
        hasToken: true,
        reason: "token_verification_failed",
      },
      "Gateway authentication failed"
    );
  });

  test("logs and returns invalid when the gateway token user is inactive", async () => {
    mockUserFindUnique.mockResolvedValue({ id: "user_1", isActive: false });

    const result = await authenticateGatewayRequest(new NextRequest("http://localhost/test"), {
      getTokenFromHeaders: () => "header.payload.signature",
      verifyToken: () => ({ userId: "user_1" }),
    });

    expect(result).toEqual({ status: "invalid" });
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      {
        hasToken: true,
        reason: "user_missing_or_inactive",
        userId: "user_1",
        userFound: true,
        isActive: false,
      },
      "Gateway authentication failed"
    );
  });

  test("propagates user lookup errors instead of converting them into invalid auth", async () => {
    const lookupError = new Error("database unavailable");
    mockUserFindUnique.mockRejectedValue(lookupError);

    await expect(
      authenticateGatewayRequest(new NextRequest("http://localhost/test"), {
        getTokenFromHeaders: () => "header.payload.signature",
        verifyToken: () => ({ userId: "user_1" }),
      })
    ).rejects.toThrow("database unavailable");
  });
});

describe("authorizeGatewayRequest", () => {
  const apiKeyAuthentication = {
    type: "apiKey" as const,
    apiKeyId: "api-key-1",
    organizationId: "org-1",
    organizationAccess: { accessControl: { read: false, write: false } },
    workspacePermissions: [],
  };

  const allow = () => Promise.resolve({ status: "allow" as const });

  const runAuthorization = ({
    authorize = vi.fn(allow),
    matches = () => true,
    gatewayToken,
  }: {
    authorize?: TGatewayRequestAuthorizer["authorize"];
    matches?: TGatewayRequestAuthorizer["matches"];
    gatewayToken?: TGatewayRequestAuthorizer["gatewayToken"];
  } = {}) =>
    authorizeGatewayRequest({
      request: new NextRequest("http://localhost:3000/api/v3/feedbackRecords?tenant_id=dir_1", {
        headers: { cookie: SESSION_COOKIE_HEADER },
      }),
      originalRequest: {
        method: "GET",
        url: new URL("http://localhost:3000/api/v3/feedbackRecords?tenant_id=dir_1"),
      },
      authorizers: [{ matches, ...(gatewayToken ? { gatewayToken } : {}), authorize }],
      requestId: "request-1",
      buildAllowResponse: () => new Response(null, { status: 200 }),
      unsupportedRouteMessage: "Unsupported gateway route",
    });

  beforeEach(() => {
    vi.resetAllMocks();
    mockApplyRateLimit.mockResolvedValue({ allowed: true });
    mockGetApiKeyFromHeaders.mockReturnValue(null);
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue(null);
    mockGetProxySession.mockResolvedValue(null);
    mockUserFindUnique.mockResolvedValue({ id: "user-jwt-1", isActive: true });
  });

  test("counts an API-key request against the key's shared v3 budget", async () => {
    mockGetApiKeyFromHeaders.mockReturnValue("fbk_key");
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue(apiKeyAuthentication);
    const authorize = vi.fn(allow);

    const response = await runAuthorization({ authorize });

    expect(response.status).toBe(200);
    expect(mockApplyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3, "api-key-1");
    expect(authorize).toHaveBeenCalledOnce();
  });

  test("counts a session-authenticated request against the user's shared v3 budget", async () => {
    mockGetProxySession.mockResolvedValue({ userId: "user-session-1" });
    const authorize = vi.fn(allow);

    const response = await runAuthorization({ authorize });

    expect(response.status).toBe(200);
    expect(mockApplyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3, "user-session-1");
    expect(authorize).toHaveBeenCalledOnce();
    // The session is looked up from the request's own Cookie header.
    expect(mockGetProxySession).toHaveBeenCalledWith(SESSION_COOKIE_HEADER);
  });

  test("counts a gateway JWT against the same user bucket as a session", async () => {
    mockGetProxySession.mockResolvedValue({ userId: "user-session-1" });
    const authorize = vi.fn(allow);

    const response = await runAuthorization({
      authorize,
      gatewayToken: {
        getTokenFromHeaders: () => "header.payload.signature",
        verifyToken: () => ({ userId: "user-jwt-1" }),
      },
    });

    expect(response.status).toBe(200);
    expect(mockApplyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3, "user-jwt-1");
    expect(authorize).toHaveBeenCalledOnce();
  });

  // The tenant, entitlement and permission checks must not run for a limited caller.
  test("refuses before authorization runs at all", async () => {
    mockGetApiKeyFromHeaders.mockReturnValue("fbk_key");
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue(apiKeyAuthentication);
    mockApplyRateLimit.mockRejectedValueOnce(new TooManyRequestsError("Rate limit exceeded", 30));
    const authorize = vi.fn(allow);

    const response = await runAuthorization({ authorize });

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("30");
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(await response.text()).toBe("Too Many Requests");
    expect(authorize).not.toHaveBeenCalled();
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      { namespace: "api:v3", requestId: "request-1", statusCode: 429 },
      "Gateway request rate limit exceeded"
    );
  });

  test("omits Retry-After when the limiter did not supply one", async () => {
    mockGetProxySession.mockResolvedValue({ userId: "user-session-1" });
    mockApplyRateLimit.mockRejectedValueOnce(new TooManyRequestsError("Rate limit exceeded"));

    const response = await runAuthorization();

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBeNull();
  });

  test("lets a non-limit failure propagate rather than answering 429", async () => {
    mockGetProxySession.mockResolvedValue({ userId: "user-session-1" });
    mockApplyRateLimit.mockRejectedValueOnce(new Error("redis is down"));

    await expect(runAuthorization()).rejects.toThrow("redis is down");
    expect(mockLoggerWarn).not.toHaveBeenCalled();
  });

  test("refuses an unauthenticated request without consuming the limit", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const response = await runAuthorization();

    expect(response.status).toBe(401);
    expect(mockApplyRateLimit).not.toHaveBeenCalled();
  });

  test("refuses an unmatched route without consuming the limit", async () => {
    const response = await runAuthorization({ matches: () => false });

    expect(response.status).toBe(400);
    expect(mockApplyRateLimit).not.toHaveBeenCalled();
  });
});
