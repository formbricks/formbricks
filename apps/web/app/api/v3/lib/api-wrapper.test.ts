import {
  mockAuthenticateRequest,
  mockGetSession,
  mockLoggerWarn,
  resetApiWrapperMocks,
} from "./__mocks__/api-wrapper-setup";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { SAME_ORIGIN_HEADERS, okResponse } from "@/app/api/v3/lib/test-utils";
import { DEFAULT_REQUEST_BODY_LIMIT_BYTES } from "@/app/lib/api/request-body";
import { getRequestHeaders } from "@/lib/request-scope";
import { getDefaultRateLimitConfig, withV3ApiWrapper } from "./api-wrapper";

describe("withV3ApiWrapper", () => {
  beforeEach(resetApiWrapperMocks);

  afterEach(() => {
    vi.clearAllMocks();
  });

  test("passes an audit log to the handler and queues success after the response", async () => {
    const { queueAuditEvent } = await import("@/modules/ee/audit-logs/lib/handler");

    mockGetSession.mockResolvedValue({
      user: { id: "user_1", name: "Test", email: "t@example.com" },
      expires: "2026-01-01",
    });

    const handler = vi.fn(({ auditLog }) => {
      expect(auditLog).toEqual(
        expect.objectContaining({
          action: "deleted",
          targetType: "survey",
          userId: "user_1",
          userType: "user",
          status: "failure",
        })
      );

      if (auditLog) {
        auditLog.targetId = "survey_1";
        auditLog.organizationId = "org_1";
        auditLog.oldObject = { id: "survey_1" };
      }

      return okResponse();
    });

    const wrapped = withV3ApiWrapper({
      auth: "both",
      action: "deleted",
      targetType: "survey",
      handler,
    });

    const response = await wrapped(
      new NextRequest("http://localhost/api/v3/surveys/survey_1", {
        method: "DELETE",
        headers: { ...SAME_ORIGIN_HEADERS, "x-request-id": "req-audit" },
      }),
      {}
    );

    expect(response.status).toBe(200);
    expect(queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "deleted",
        targetType: "survey",
        targetId: "survey_1",
        organizationId: "org_1",
        userId: "user_1",
        userType: "user",
        status: "success",
        oldObject: { id: "survey_1" },
      })
    );
  });

  test("opens a request scope, so code under the handler reads this request's headers", async () => {
    mockGetSession.mockResolvedValue({
      user: { id: "user_1", name: "Test", email: "t@example.com" },
      expires: "2026-01-01",
    });

    // The host's ambient headers (mocked in vitestSetup) carry no such header.
    const wrapped = withV3ApiWrapper({
      auth: "both",
      handler: async () => Response.json({ probe: (await getRequestHeaders()).get("x-scope-probe") }),
    });

    const response = await wrapped(
      new NextRequest("http://localhost/api/v3/surveys", {
        headers: { ...SAME_ORIGIN_HEADERS, "x-scope-probe": "from-request" },
      }),
      {}
    );

    expect(await response.json()).toEqual({ probe: "from-request" });
  });

  test("queues a failure audit log when the handler returns a non-ok response", async () => {
    const { queueAuditEvent } = await import("@/modules/ee/audit-logs/lib/handler");

    mockAuthenticateRequest.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: true, write: true } },
      workspacePermissions: [],
    });

    const wrapped = withV3ApiWrapper({
      auth: "both",
      action: "deleted",
      targetType: "survey",
      handler: ({ auditLog }) => {
        if (auditLog) {
          auditLog.targetId = "survey_2";
        }

        return Promise.resolve(new Response("forbidden", { status: 403 }));
      },
    });

    const response = await wrapped(
      new NextRequest("http://localhost/api/v3/surveys/survey_2", {
        method: "DELETE",
        headers: {
          "x-request-id": "req-failure-audit",
          "x-api-key": "fbk_test",
        },
      }),
      {}
    );

    expect(response.status).toBe(403);
    expect(queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "deleted",
        targetType: "survey",
        targetId: "survey_2",
        organizationId: "org_1",
        userId: "key_1",
        userType: "api",
        status: "failure",
        eventId: "req-failure-audit",
      })
    );
  });

  test("uses session auth first in both mode and injects request id into plain responses", async () => {
    const { applyRateLimit } = await import("@/modules/core/rate-limit/helpers");
    mockGetSession.mockResolvedValue({
      user: { id: "user_1", name: "Test", email: "t@example.com" },
      expires: "2026-01-01",
    });

    const handler = vi.fn(({ authentication, requestId, instance }) => {
      expect(authentication).toMatchObject({ user: { id: "user_1" } });
      expect(requestId).toBe("req-1");
      expect(instance).toBe("/api/v3/surveys");
      return okResponse();
    });

    const wrapped = withV3ApiWrapper({
      auth: "both",
      handler,
    });

    const response = await wrapped(
      new NextRequest("http://localhost/api/v3/surveys?limit=10", {
        headers: { "x-request-id": "req-1" },
      }),
      {}
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("X-Request-Id")).toBe("req-1");
    expect(handler).toHaveBeenCalledOnce();
    expect(vi.mocked(applyRateLimit)).toHaveBeenCalledWith(
      expect.objectContaining({ namespace: "api:v3" }),
      "user_1"
    );
    expect(mockAuthenticateRequest).not.toHaveBeenCalled();
  });

  test("charges an /api/internal route the dashboard's own bucket, not the public API's", async () => {
    const { applyRateLimit } = await import("@/modules/core/rate-limit/helpers");
    mockGetSession.mockResolvedValue({
      user: { id: "user_1", name: "Test", email: "t@example.com" },
      expires: "2026-01-01",
    });
    const wrapped = withV3ApiWrapper({ auth: "session", handler: okResponse });

    const response = await wrapped(new NextRequest("http://localhost/api/internal/tags"), {});

    expect(response.status).toBe(200);
    expect(vi.mocked(applyRateLimit)).toHaveBeenCalledWith(
      expect.objectContaining({ namespace: "api:internal", allowedPerInterval: 600 }),
      "user_1"
    );
    expect(vi.mocked(applyRateLimit)).not.toHaveBeenCalledWith(
      expect.objectContaining({ namespace: "api:v3" }),
      expect.anything()
    );
  });

  test.each([
    ["/api/internal/tags", "api:internal"],
    ["/sub/api/internal/tags", "api:internal"],
    ["/api/v3/surveys", "api:v3"],
    ["/sub/api/v3/surveys", "api:v3"],
    ["/api/v3/things/api/internal/x", "api:v3"],
  ])("picks the default bucket for %s, a basePath prefix included", (pathname, namespace) => {
    expect(getDefaultRateLimitConfig(pathname).namespace).toBe(namespace);
  });

  test("falls back to api key auth in both mode", async () => {
    const { applyRateLimit } = await import("@/modules/core/rate-limit/helpers");
    mockAuthenticateRequest.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: true, write: false } },
      workspacePermissions: [],
    });

    const handler = vi.fn(({ authentication }) => {
      expect(authentication).toMatchObject({ apiKeyId: "key_1" });
      return okResponse();
    });

    const wrapped = withV3ApiWrapper({
      auth: "both",
      handler,
    });

    const response = await wrapped(
      new NextRequest("http://localhost/api/v3/surveys", {
        headers: { "x-api-key": "fbk_test" },
      }),
      {}
    );

    expect(response.status).toBe(200);
    expect(vi.mocked(applyRateLimit)).toHaveBeenCalledWith(
      expect.objectContaining({ namespace: "api:v3" }),
      "key_1"
    );
    expect(mockGetSession).not.toHaveBeenCalled();
  });

  test("uses bearer API keys before session auth in both mode", async () => {
    mockGetSession.mockResolvedValue({
      user: { id: "user_1", name: "Test", email: "t@example.com" },
      expires: "2026-01-01",
    });
    mockAuthenticateRequest.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_2",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: true, write: true } },
      workspacePermissions: [],
    });

    const wrapped = withV3ApiWrapper({
      auth: "both",
      handler: ({ authentication }) => {
        expect(authentication).toMatchObject({ apiKeyId: "key_2" });
        return okResponse();
      },
    });

    const response = await wrapped(
      new NextRequest("http://localhost/api/v3/surveys", {
        headers: { authorization: "Bearer fbk_test" },
      }),
      {}
    );

    expect(response.status).toBe(200);
    expect(mockAuthenticateRequest).toHaveBeenCalledOnce();
    expect(mockGetSession).not.toHaveBeenCalled();
  });

  test("refuses an organization-only API key by default", async () => {
    mockAuthenticateRequest.mockResolvedValue(null);

    const wrapped = withV3ApiWrapper({
      auth: "both",
      handler: vi.fn(okResponse),
    });

    const response = await wrapped(
      new NextRequest("http://localhost/api/v3/surveys", { headers: { "x-api-key": "fbk_test" } }),
      {}
    );

    expect(response.status).toBe(401);
    expect(mockAuthenticateRequest).toHaveBeenCalledWith(expect.anything(), {
      allowOrganizationOnlyApiKey: false,
    });
  });

  test("admits an organization-only API key on a route that opts in (ENG-7746)", async () => {
    mockAuthenticateRequest.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_org",
      organizationId: "org_1",
      organizationAccess: {
        accessControl: { read: false, write: false },
        contactDirectories: { read: true, write: true },
      },
      workspacePermissions: [],
    });

    const handler = vi.fn(({ authentication }) => {
      expect(authentication).toMatchObject({ apiKeyId: "key_org", workspacePermissions: [] });
      return okResponse();
    });

    const wrapped = withV3ApiWrapper({
      auth: "both",
      allowOrganizationOnlyApiKey: true,
      handler,
    });

    const response = await wrapped(
      new NextRequest("http://localhost/api/v3/contact-directories", {
        headers: { "x-api-key": "fbk_test" },
      }),
      {}
    );

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
    expect(mockAuthenticateRequest).toHaveBeenCalledWith(expect.anything(), {
      allowOrganizationOnlyApiKey: true,
      requireNoWorkspaceGrants: true,
    });
  });

  test("returns 401 problem response when authentication is required but missing", async () => {
    const handler = vi.fn(okResponse);
    const wrapped = withV3ApiWrapper({
      auth: "both",
      handler,
    });

    const response = await wrapped(new NextRequest("http://localhost/api/v3/surveys"), {});

    expect(response.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
    expect(response.headers.get("Content-Type")).toBe("application/problem+json");
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 401,
        detail: "Not authenticated",
      }),
      "V3 API authentication failed"
    );
  });

  /**
   * RFC 9110 §15.5.2 asks a 401 for a challenge "applicable to the target resource". Bearer is applicable
   * where this API accepts `Authorization: Bearer <fbk_…>` — the `apiKey` and `both` modes — and is a
   * false statement on a session-cookie route, which consults no HTTP authentication scheme at all.
   * Pinned per mode, because the difference is the whole point and a single default cannot express it.
   */
  test("a 401 on a bearer-accepting route carries the challenge", async () => {
    const wrapped = withV3ApiWrapper({
      auth: "both",
      handler: vi.fn(okResponse),
    });

    const response = await wrapped(new NextRequest("http://localhost/api/v3/surveys"), {});

    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toBe('Bearer realm="formbricks"');
  });

  test("a 401 on a session-only route carries no challenge", async () => {
    mockGetSession.mockResolvedValue(null);
    const wrapped = withV3ApiWrapper({
      auth: "session",
      handler: vi.fn(okResponse),
    });

    const response = await wrapped(new NextRequest("http://localhost/api/v3/tags"), {});

    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toBeNull();
  });

  test("returns 400 problem response for invalid query input", async () => {
    mockGetSession.mockResolvedValue({
      user: { id: "user_1" },
      expires: "2026-01-01",
    });

    const handler = vi.fn(okResponse);
    const wrapped = withV3ApiWrapper({
      auth: "both",
      schemas: {
        query: z.object({
          limit: z.coerce.number().int().positive(),
        }),
      },
      handler,
    });

    const response = await wrapped(
      new NextRequest("http://localhost/api/v3/surveys?limit=oops", {
        headers: { "x-request-id": "req-invalid" },
      }),
      {}
    );

    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
    const body = await response.json();
    expect(body.invalid_params).toEqual(expect.arrayContaining([expect.objectContaining({ name: "limit" })]));
    expect(body.requestId).toBe("req-invalid");
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 400,
        detail: "Invalid query parameters",
        invalidParamCount: 1,
        invalidParamNames: ["limit"],
      }),
      "V3 API request validation failed"
    );
  });

  test("parses body, repeated query params, and async route params", async () => {
    const handler = vi.fn(({ parsedInput }) => {
      expect(parsedInput).toEqual({
        body: { name: "Survey API" },
        query: { tag: ["a", "b"] },
        params: { workspaceId: "ws_123" },
      });

      return Promise.resolve(
        Response.json(
          { ok: true },
          {
            headers: {
              "X-Request-Id": "handler-request-id",
            },
          }
        )
      );
    });

    const wrapped = withV3ApiWrapper({
      auth: "none",
      schemas: {
        body: z.object({
          name: z.string(),
        }),
        query: z.object({
          tag: z.array(z.string()),
        }),
        params: z.object({
          workspaceId: z.string(),
        }),
      },
      handler,
    });

    const response = await wrapped(
      new NextRequest("http://localhost/api/v3/surveys?tag=a&tag=b", {
        method: "POST",
        body: JSON.stringify({ name: "Survey API" }),
        headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
      }),
      {
        params: Promise.resolve({
          workspaceId: "ws_123",
        }),
      }
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("X-Request-Id")).toBe("handler-request-id");
    expect(handler).toHaveBeenCalledOnce();
  });

  test("returns 400 problem response for malformed JSON input", async () => {
    const handler = vi.fn(okResponse);
    const wrapped = withV3ApiWrapper({
      auth: "none",
      schemas: {
        body: z.object({
          name: z.string(),
        }),
      },
      handler,
    });

    const response = await wrapped(
      new NextRequest("http://localhost/api/v3/surveys", {
        method: "POST",
        body: "{",
        headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
      }),
      {}
    );

    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
    const body = await response.json();
    expect(body.invalid_params).toEqual([
      {
        name: "body",
        reason: "Malformed JSON input, please check your request body",
      },
    ]);
    // The count and names, never the entries: the array is as long as the caller made it (ENG-3384).
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 400,
        detail: "Invalid request body",
        invalidParamCount: 1,
        invalidParamNames: ["body"],
      }),
      "V3 API request validation failed"
    );
    expect(mockLoggerWarn.mock.calls.at(-1)?.[0]).not.toHaveProperty("invalidParams");
  });

  test("returns 413 problem response for oversized JSON input", async () => {
    const handler = vi.fn(okResponse);
    const wrapped = withV3ApiWrapper({
      auth: "none",
      schemas: {
        body: z.object({
          name: z.string(),
        }),
      },
      handler,
    });

    const response = await wrapped(
      new NextRequest("http://localhost/api/v3/surveys", {
        method: "POST",
        body: "{}",
        headers: {
          ...SAME_ORIGIN_HEADERS,
          "Content-Length": String(DEFAULT_REQUEST_BODY_LIMIT_BYTES + 1),
          "Content-Type": "application/json",
          "x-request-id": "req-payload-too-large",
        },
      }),
      {}
    );

    expect(response.status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({
        code: "payload_too_large",
        detail: `Request body must not exceed ${DEFAULT_REQUEST_BODY_LIMIT_BYTES} bytes`,
        requestId: "req-payload-too-large",
        status: 413,
        title: "Payload Too Large",
      })
    );
  });

  test("returns 400 problem response for invalid route params", async () => {
    const handler = vi.fn(okResponse);
    const wrapped = withV3ApiWrapper({
      auth: "none",
      schemas: {
        params: z.object({
          workspaceId: z.string().min(3),
        }),
      },
      handler,
    });

    const response = await wrapped(new NextRequest("http://localhost/api/v3/surveys"), {
      params: Promise.resolve({
        workspaceId: "x",
      }),
    });

    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
    const body = await response.json();
    expect(body.invalid_params).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "workspaceId" })])
    );
  });
});
