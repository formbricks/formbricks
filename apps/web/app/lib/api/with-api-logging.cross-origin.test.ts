import {
  AuthMethod,
  V1_MANAGEMENT_SURVEYS_URL,
  createMockRequest,
  mockApiAuthentication,
} from "./__mocks__/with-api-logging-setup";
import * as Sentry from "@sentry/nextjs";
import { Mock, beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { AuthenticationMethod } from "@/app/middleware/endpoint-validator";
import { responses } from "./response";

describe("withV1ApiWrapper", () => {
  beforeEach(() => {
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
  });

  describe("cross-origin refusal", () => {
    const STORAGE_URL = "https://api.test/api/v1/management/storage";

    const setUpBothAuthRoute = async () => {
      const { isClientSideApiRoute, isManagementApiRoute, isIntegrationRoute } =
        await import("@/app/middleware/endpoint-validator");
      const { applyRateLimit } = await import("@/modules/core/rate-limit/helpers");
      vi.mocked(isClientSideApiRoute).mockReturnValue({ isClientSideApi: false, isRateLimited: true });
      vi.mocked(isManagementApiRoute).mockReturnValue({
        isManagementApi: true,
        authenticationMethod: AuthMethod.Both,
      });
      vi.mocked(isIntegrationRoute).mockReturnValue(false);
      vi.mocked(applyRateLimit).mockResolvedValue({ allowed: true });
    };

    const mockSession = async () => {
      const { getSession } = await import("@/modules/auth/lib/session");
      vi.mocked(getSession).mockResolvedValue({
        user: { id: "user-1" },
        expires: "2999-01-01T00:00:00.000Z",
      });
    };

    test.each(["same-site", "cross-site"])(
      "refuses a session-authenticated POST with Sec-Fetch-Site %s before the handler or rate limit",
      async (site) => {
        await setUpBothAuthRoute();
        await mockSession();
        const { applyRateLimit } = await import("@/modules/core/rate-limit/helpers");
        const handler = vi.fn();
        const req = createMockRequest({
          method: "POST",
          url: STORAGE_URL,
          headers: new Map([["sec-fetch-site", site]]),
        });
        const { withV1ApiWrapper } = await import("./with-api-logging");
        const res = await withV1ApiWrapper({ handler })(req, undefined);

        expect(res.status).toBe(403);
        expect(handler).not.toHaveBeenCalled();
        expect(applyRateLimit).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith(
          expect.objectContaining({ refusal: "sec_fetch_site", statusCode: 403 }),
          "V1 API cross-origin session request refused"
        );
      }
    );

    test("refuses a session-authenticated POST from an untrusted Origin when Sec-Fetch-Site is absent", async () => {
      await setUpBothAuthRoute();
      await mockSession();
      const handler = vi.fn();
      const req = createMockRequest({
        method: "POST",
        url: STORAGE_URL,
        headers: new Map([
          ["origin", "https://evil.example.com"],
          ["host", "api.test"],
        ]),
      });
      const { withV1ApiWrapper } = await import("./with-api-logging");
      const res = await withV1ApiWrapper({ handler })(req, undefined);

      expect(res.status).toBe(403);
      expect(handler).not.toHaveBeenCalled();
    });

    test("lets a same-origin session-authenticated POST through", async () => {
      await setUpBothAuthRoute();
      await mockSession();
      const handler = vi.fn().mockResolvedValue({ response: responses.successResponse({ ok: true }) });
      const req = createMockRequest({
        method: "POST",
        url: STORAGE_URL,
        headers: new Map([["sec-fetch-site", "same-origin"]]),
      });
      const { withV1ApiWrapper } = await import("./with-api-logging");
      const res = await withV1ApiWrapper({ handler })(req, undefined);

      expect(res.status).toBe(200);
      expect(handler).toHaveBeenCalled();
    });

    test("never checks an API-key caller, whatever the browser headers say", async () => {
      await setUpBothAuthRoute();
      const { authenticateRequest } = await import("@/app/api/v1/auth");
      vi.mocked(authenticateRequest).mockResolvedValue(mockApiAuthentication);
      const handler = vi.fn().mockResolvedValue({ response: responses.successResponse({ ok: true }) });
      const req = createMockRequest({
        method: "POST",
        url: STORAGE_URL,
        headers: new Map([
          ["x-api-key", "fbk_test"],
          ["sec-fetch-site", "cross-site"],
        ]),
      });
      const { withV1ApiWrapper } = await import("./with-api-logging");
      const res = await withV1ApiWrapper({ handler })(req, undefined);

      expect(res.status).toBe(200);
      expect(handler).toHaveBeenCalled();
    });
  });

  test("skips app rate limiting for Envoy-covered API-key management routes", async () => {
    const { applyRateLimit } = await import("@/modules/core/rate-limit/helpers");
    const { isClientSideApiRoute, isManagementApiRoute, isIntegrationRoute } =
      await import("@/app/middleware/endpoint-validator");
    const { authenticateRequest } = await import("@/app/api/v1/auth");

    vi.mocked(authenticateRequest).mockResolvedValue(mockApiAuthentication);
    vi.mocked(isClientSideApiRoute).mockReturnValue({ isClientSideApi: false, isRateLimited: true });
    vi.mocked(isManagementApiRoute).mockReturnValue({
      isManagementApi: true,
      authenticationMethod: AuthMethod.ApiKey,
    });
    vi.mocked(isIntegrationRoute).mockReturnValue(false);
    vi.mocked(applyRateLimit).mockResolvedValue({ allowed: true });

    const handler = vi.fn().mockResolvedValue({
      response: responses.successResponse({ data: "test" }),
    });

    const req = createMockRequest({
      url: V1_MANAGEMENT_SURVEYS_URL,
      headers: new Map([["x-api-key", "fbk_test"]]),
    });
    const { withV1ApiWrapper } = await import("./with-api-logging");
    const wrapped = withV1ApiWrapper({ handler });
    const res = await wrapped(req, undefined);

    expect(res.status).toBe(200);
    expect(applyRateLimit).not.toHaveBeenCalled();
  });

  // Envoy keys the API-key limit on the `x-api-key` header, so a key sent as `Authorization: Bearer`
  // (or behind a blank `x-api-key`) never reaches an Envoy counter and the app must count it (ENG-8025).
  test.each([
    ["a Bearer token", new Map([["authorization", "Bearer fbk_test"]])],
    [
      "a Bearer token behind a blank x-api-key",
      new Map([
        ["x-api-key", "  "],
        ["authorization", "Bearer fbk_test"],
      ]),
    ],
  ])("applies the app rate limit to API-key management routes sent with %s", async (_, headers) => {
    const { applyRateLimit } = await import("@/modules/core/rate-limit/helpers");
    const { isClientSideApiRoute, isManagementApiRoute, isIntegrationRoute } =
      await import("@/app/middleware/endpoint-validator");
    const { authenticateRequest } = await import("@/app/api/v1/auth");

    vi.mocked(authenticateRequest).mockResolvedValue(mockApiAuthentication);
    vi.mocked(isClientSideApiRoute).mockReturnValue({ isClientSideApi: false, isRateLimited: true });
    vi.mocked(isManagementApiRoute).mockReturnValue({
      isManagementApi: true,
      authenticationMethod: AuthMethod.ApiKey,
    });
    vi.mocked(isIntegrationRoute).mockReturnValue(false);
    vi.mocked(applyRateLimit).mockRejectedValue(new TooManyRequestsError("Rate limit exceeded"));

    const handler = vi.fn();
    const req = createMockRequest({ url: V1_MANAGEMENT_SURVEYS_URL, headers });
    const { withV1ApiWrapper } = await import("./with-api-logging");
    const res = await withV1ApiWrapper({ handler })(req, undefined);

    expect(res.status).toBe(429);
    expect(handler).not.toHaveBeenCalled();
    expect(applyRateLimit).toHaveBeenCalledWith(expect.anything(), "api-key-1");
  });

  test("applies the app rate limit to API-key management routes when Envoy is not deployed", async () => {
    vi.doMock("@/lib/constants", () => ({
      AUDIT_LOG_ENABLED: true,
      IS_PRODUCTION: true,
      SENTRY_DSN: "dsn",
      ENCRYPTION_KEY: "test-key",
      REDIS_URL: "redis://localhost:6379",
      ENVOY_RATE_LIMITING_ENABLED: false,
      WEBAPP_URL: "https://app.test",
      AUTH_TRUSTED_ORIGINS: ["https://app.test"],
      BETTER_AUTH_ENV_TRUSTED_ORIGINS: [],
    }));
    const { applyRateLimit } = await import("@/modules/core/rate-limit/helpers");
    const { isClientSideApiRoute, isManagementApiRoute, isIntegrationRoute } =
      await import("@/app/middleware/endpoint-validator");
    const { authenticateRequest } = await import("@/app/api/v1/auth");

    vi.mocked(authenticateRequest).mockResolvedValue(mockApiAuthentication);
    vi.mocked(isClientSideApiRoute).mockReturnValue({ isClientSideApi: false, isRateLimited: true });
    vi.mocked(isManagementApiRoute).mockReturnValue({
      isManagementApi: true,
      authenticationMethod: AuthMethod.ApiKey,
    });
    vi.mocked(isIntegrationRoute).mockReturnValue(false);
    vi.mocked(applyRateLimit).mockRejectedValue(new TooManyRequestsError("Rate limit exceeded"));

    const handler = vi.fn();
    const req = createMockRequest({ url: V1_MANAGEMENT_SURVEYS_URL });
    const { withV1ApiWrapper } = await import("./with-api-logging");
    const wrapped = withV1ApiWrapper({ handler });
    const res = await wrapped(req, undefined);

    expect(res.status).toBe(429);
    expect(handler).not.toHaveBeenCalled();
    expect(applyRateLimit).toHaveBeenCalledWith(expect.anything(), "api-key-1");
  });

  test("returns a generic error for unexpected client rate limit failures", async () => {
    const { applyIPRateLimit } = await import("@/modules/core/rate-limit/helpers");
    const { isClientSideApiRoute, isManagementApiRoute, isIntegrationRoute } =
      await import("@/app/middleware/endpoint-validator");
    const { authenticateRequest } = await import("@/app/api/v1/auth");

    vi.mocked(authenticateRequest).mockResolvedValue(null);
    vi.mocked(isClientSideApiRoute).mockReturnValue({ isClientSideApi: true, isRateLimited: true });
    vi.mocked(isManagementApiRoute).mockReturnValue({
      isManagementApi: false,
      authenticationMethod: AuthenticationMethod.None,
    });
    vi.mocked(isIntegrationRoute).mockReturnValue(false);

    const underlyingError = new Error("Failed to hash IP");
    vi.mocked(applyIPRateLimit).mockRejectedValue(underlyingError);

    const handler = vi.fn();
    const req = createMockRequest({
      url: "/api/v1/client/ck12345678901234567890123/displays",
      headers: new Map([["x-request-id", "rate-limit-failure"]]),
    });
    const { withV1ApiWrapper } = await import("./with-api-logging");
    const wrapped = withV1ApiWrapper({ handler });
    const res = await wrapped(req, undefined);

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      code: "internal_server_error",
      message: "Something went wrong. Please try again.",
      details: {},
    });
    expect(handler).not.toHaveBeenCalled();
    expect(Sentry.captureException).toHaveBeenCalledWith(
      underlyingError,
      expect.objectContaining({
        tags: expect.objectContaining({
          correlationId: "rate-limit-failure",
          path: "/api/v1/client/ck12345678901234567890123/displays",
        }),
        contexts: expect.objectContaining({
          apiRequest: expect.objectContaining({
            status: 500,
          }),
        }),
      })
    );
  });

  test("skips audit log creation when no action/targetType provided", async () => {
    const { queueAuditEvent: mockedQueueAuditEvent } =
      (await import("@/modules/ee/audit-logs/lib/handler")) as unknown as { queueAuditEvent: Mock };
    const { authenticateRequest } = await import("@/app/api/v1/auth");
    const { isClientSideApiRoute, isManagementApiRoute, isIntegrationRoute } =
      await import("@/app/middleware/endpoint-validator");

    vi.mocked(authenticateRequest).mockResolvedValue(mockApiAuthentication);
    vi.mocked(isClientSideApiRoute).mockReturnValue({ isClientSideApi: false, isRateLimited: true });
    vi.mocked(isManagementApiRoute).mockReturnValue({
      isManagementApi: true,
      authenticationMethod: AuthMethod.ApiKey,
    });
    vi.mocked(isIntegrationRoute).mockReturnValue(false);

    const handler = vi.fn().mockResolvedValue({
      response: responses.successResponse({ data: "test" }),
    });

    const req = createMockRequest({ url: V1_MANAGEMENT_SURVEYS_URL });
    const { withV1ApiWrapper } = await import("./with-api-logging");
    const wrapped = withV1ApiWrapper({ handler });
    await wrapped(req, undefined);

    expect(handler).toHaveBeenCalledWith({
      req,
      props: undefined,
      auditLog: undefined,
      authentication: mockApiAuthentication,
    });
    expect(mockedQueueAuditEvent).not.toHaveBeenCalled();
  });

  test("does not allow organization-only API keys by default", async () => {
    const { authenticateRequest } = await import("@/app/api/v1/auth");
    const { isClientSideApiRoute, isManagementApiRoute, isIntegrationRoute } =
      await import("@/app/middleware/endpoint-validator");

    vi.mocked(authenticateRequest).mockResolvedValue(null);
    vi.mocked(isClientSideApiRoute).mockReturnValue({ isClientSideApi: false, isRateLimited: true });
    vi.mocked(isManagementApiRoute).mockReturnValue({
      isManagementApi: true,
      authenticationMethod: AuthMethod.ApiKey,
    });
    vi.mocked(isIntegrationRoute).mockReturnValue(false);

    const handler = vi.fn();
    const req = createMockRequest({ url: "https://api.test/api/v1/management/action-classes" });
    const { withV1ApiWrapper } = await import("./with-api-logging");
    const wrapped = withV1ApiWrapper({ handler });
    const response = await wrapped(req, undefined);

    expect(response.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
    expect(authenticateRequest).toHaveBeenCalledWith(req, { allowOrganizationOnlyApiKey: false });
  });

  test("allows organization-only API keys when the route opts in", async () => {
    const { authenticateRequest } = await import("@/app/api/v1/auth");
    const { isClientSideApiRoute, isManagementApiRoute, isIntegrationRoute } =
      await import("@/app/middleware/endpoint-validator");

    vi.mocked(authenticateRequest).mockResolvedValue(mockApiAuthentication);
    vi.mocked(isClientSideApiRoute).mockReturnValue({ isClientSideApi: false, isRateLimited: true });
    vi.mocked(isManagementApiRoute).mockReturnValue({
      isManagementApi: true,
      authenticationMethod: AuthMethod.ApiKey,
    });
    vi.mocked(isIntegrationRoute).mockReturnValue(false);

    const handler = vi.fn().mockResolvedValue({
      response: responses.successResponse({ data: "test" }),
    });
    const req = createMockRequest({ url: V1_MANAGEMENT_SURVEYS_URL });
    const { withV1ApiWrapper } = await import("./with-api-logging");
    const wrapped = withV1ApiWrapper({ handler, allowOrganizationOnlyApiKey: true });
    const response = await wrapped(req, undefined);

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalled();
    expect(authenticateRequest).toHaveBeenCalledWith(req, { allowOrganizationOnlyApiKey: true });
  });
});

describe("buildAuditLogBaseObject", () => {
  test("creates audit log base object with correct structure", async () => {
    const { buildAuditLogBaseObject } = await import("./with-api-logging");

    const result = buildAuditLogBaseObject("created", "survey", V1_MANAGEMENT_SURVEYS_URL);

    expect(result).toEqual({
      action: "created",
      targetType: "survey",
      userId: "unknown",
      targetId: "unknown",
      organizationId: "unknown",
      status: "failure",
      oldObject: undefined,
      newObject: undefined,
      userType: "api",
      apiUrl: V1_MANAGEMENT_SURVEYS_URL,
    });
  });
});
