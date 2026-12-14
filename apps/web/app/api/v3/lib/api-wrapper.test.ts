import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { ResourceNotFoundError, TooManyRequestsError } from "@formbricks/types/errors";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { reportApiError } from "@/app/lib/api/api-error-reporter";
import { ConcurrencyLimiter } from "@/app/lib/api/concurrency-limiter";
import { DEFAULT_REQUEST_BODY_LIMIT_BYTES } from "@/app/lib/api/request-body";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { formatZodIssues, getDefaultRateLimitConfig, withV3ApiWrapper } from "./api-wrapper";
import { V3_REQUEST_ARRAY_MAX_ITEMS, V3_REQUEST_MAX_DEPTH } from "./array-budget";
import { V3_INVALID_PARAMS_MAX } from "./invalid-params";

const { mockAuthenticateRequest, mockGetSession } = vi.hoisted(() => ({
  mockAuthenticateRequest: vi.fn(),
  mockGetSession: vi.fn(),
}));

const { mockQueueAuditEvent, mockBuildAuditLogBaseObject } = vi.hoisted(() => ({
  mockQueueAuditEvent: vi.fn().mockImplementation(async () => undefined),
  mockBuildAuditLogBaseObject: vi.fn((action: string, targetType: string, apiUrl: string) => ({
    action,
    targetType,
    userId: "unknown",
    targetId: "unknown",
    organizationId: "unknown",
    status: "failure",
    oldObject: undefined,
    newObject: undefined,
    userType: "api",
    apiUrl,
  })),
}));

const { mockLoggerWarn, mockLoggerError } = vi.hoisted(() => ({
  mockLoggerWarn: vi.fn(),
  mockLoggerError: vi.fn(),
}));

vi.mock("@/modules/auth/lib/session", () => ({
  getSession: mockGetSession,
}));

vi.mock("@/app/api/v1/auth", () => ({
  authenticateRequest: mockAuthenticateRequest,
}));

vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEvent: mockQueueAuditEvent,
}));

vi.mock("@/app/lib/api/with-api-logging", () => ({
  buildAuditLogBaseObject: mockBuildAuditLogBaseObject,
}));

vi.mock("@/app/lib/api/api-error-reporter", () => ({ reportApiError: vi.fn() }));
vi.mock("@formbricks/logger", () => ({
  logger: {
    withContext: vi.fn(() => ({
      error: mockLoggerError,
      warn: mockLoggerWarn,
    })),
  },
}));

describe("withV3ApiWrapper", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockGetSession.mockResolvedValue(null);
    mockAuthenticateRequest.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  test("passes an audit log to the handler and queues success after the response", async () => {
    const { queueAuditEvent } = await import("@/modules/ee/audit-logs/lib/handler");

    mockGetSession.mockResolvedValue({
      user: { id: "user_1", name: "Test", email: "t@example.com" },
      expires: "2026-01-01",
    });

    const handler = vi.fn(async ({ auditLog }) => {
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

      return Response.json({ ok: true });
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
      handler: async ({ auditLog }) => {
        if (auditLog) {
          auditLog.targetId = "survey_2";
        }

        return new Response("forbidden", { status: 403 });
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

    const handler = vi.fn(async ({ authentication, requestId, instance }) => {
      expect(authentication).toMatchObject({ user: { id: "user_1" } });
      expect(requestId).toBe("req-1");
      expect(instance).toBe("/api/v3/surveys");
      return Response.json({ ok: true });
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
    const wrapped = withV3ApiWrapper({ auth: "session", handler: async () => Response.json({ ok: true }) });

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

    const handler = vi.fn(async ({ authentication }) => {
      expect(authentication).toMatchObject({ apiKeyId: "key_1" });
      return Response.json({ ok: true });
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
      handler: async ({ authentication }) => {
        expect(authentication).toMatchObject({ apiKeyId: "key_2" });
        return Response.json({ ok: true });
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
      handler: vi.fn(async () => Response.json({ ok: true })),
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

    const handler = vi.fn(async ({ authentication }) => {
      expect(authentication).toMatchObject({ apiKeyId: "key_org", workspacePermissions: [] });
      return Response.json({ ok: true });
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
    const handler = vi.fn(async () => Response.json({ ok: true }));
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
      handler: vi.fn(async () => Response.json({ ok: true })),
    });

    const response = await wrapped(new NextRequest("http://localhost/api/v3/surveys"), {});

    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toBe('Bearer realm="formbricks"');
  });

  test("a 401 on a session-only route carries no challenge", async () => {
    mockGetSession.mockResolvedValue(null);
    const wrapped = withV3ApiWrapper({
      auth: "session",
      handler: vi.fn(async () => Response.json({ ok: true })),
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

    const handler = vi.fn(async () => Response.json({ ok: true }));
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
    const handler = vi.fn(async ({ parsedInput }) => {
      expect(parsedInput).toEqual({
        body: { name: "Survey API" },
        query: { tag: ["a", "b"] },
        params: { workspaceId: "ws_123" },
      });

      return Response.json(
        { ok: true },
        {
          headers: {
            "X-Request-Id": "handler-request-id",
          },
        }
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
    const handler = vi.fn(async () => Response.json({ ok: true }));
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
    const handler = vi.fn(async () => Response.json({ ok: true }));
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
    const handler = vi.fn(async () => Response.json({ ok: true }));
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

  test("preserves machine-readable validation metadata from Zod issues", async () => {
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const wrapped = withV3ApiWrapper({
      auth: "none",
      schemas: {
        body: z.unknown().superRefine((_value, ctx) => {
          ctx.addIssue({
            code: "custom",
            message: "Unsupported field 'extra'",
            path: ["extra"],
            params: { code: "unsupported_field" },
          });
        }),
      },
      handler,
    });

    const response = await wrapped(
      new NextRequest("http://localhost/api/v3/surveys", {
        method: "POST",
        body: JSON.stringify({ extra: true }),
        headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
      }),
      {}
    );

    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
    const body = await response.json();
    expect(body.invalid_params).toEqual([
      {
        name: "extra",
        reason: "Unsupported field 'extra'",
        code: "unsupported_field",
      },
    ]);
  });

  test("returns 429 problem response when rate limited", async () => {
    const { applyRateLimit } = await import("@/modules/core/rate-limit/helpers");
    mockGetSession.mockResolvedValue({
      user: { id: "user_1" },
      expires: "2026-01-01",
    });
    vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("Too many requests", 60));

    const wrapped = withV3ApiWrapper({
      auth: "both",
      handler: async () => Response.json({ ok: true }),
    });

    const response = await wrapped(new NextRequest("http://localhost/api/v3/surveys"), {});

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
    const body = await response.json();
    expect(body.code).toBe("too_many_requests");
  });

  test("applies rate limiting before parsing request bodies", async () => {
    const { applyRateLimit } = await import("@/modules/core/rate-limit/helpers");
    mockGetSession.mockResolvedValue({
      user: { id: "user_1" },
      expires: "2026-01-01",
    });
    vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("Too many requests", 60));

    const handler = vi.fn(async () => Response.json({ ok: true }));
    const wrapped = withV3ApiWrapper({
      auth: "both",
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

    expect(response.status).toBe(429);
    expect(handler).not.toHaveBeenCalled();
    const body = await response.json();
    expect(body.code).toBe("too_many_requests");
  });

  test("returns 500 problem response when the handler throws unexpectedly", async () => {
    mockGetSession.mockResolvedValue({
      user: { id: "user_1" },
      expires: "2026-01-01",
    });

    const wrapped = withV3ApiWrapper({
      auth: "both",
      handler: async () => {
        throw new Error("boom");
      },
    });

    const response = await wrapped(
      new NextRequest("http://localhost/api/v3/surveys", {
        headers: { "x-request-id": "req-boom" },
      }),
      {}
    );

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.code).toBe("internal_server_error");
    expect(body.requestId).toBe("req-boom");
  });

  /**
   * The wrapper's catch is a backstop, not a flattener: operations map their own throws (they must — the
   * MCP tools call them without this wrapper), so anything arriving here escaped that and gets the same
   * treatment rather than a blanket 500. A missing resource is the case that matters, because 403-not-404
   * is the disclosure rule the whole surface relies on.
   */
  test("maps a thrown ResourceNotFoundError to 403, not a blanket 500", async () => {
    mockGetSession.mockResolvedValue({ user: { id: "user_1" }, expires: "2026-01-01" });

    const wrapped = withV3ApiWrapper({
      auth: "both",
      handler: async () => {
        throw new ResourceNotFoundError("Survey", "survey_secret");
      },
    });

    const response = await wrapped(
      new NextRequest("http://localhost/api/v3/surveys", {
        headers: { "x-request-id": "req-missing" },
      }),
      {}
    );

    expect(response.status).toBe(403);
    const body = await response.json();
    expect(body.code).toBe("forbidden");
    expect(body.requestId).toBe("req-missing");
    expect(JSON.stringify(body)).not.toContain("survey_secret");
  });

  // The catch queues the audit event before mapping, so a throw stays attributable.
  test("queues a failure audit log when the handler throws", async () => {
    mockGetSession.mockResolvedValue({ user: { id: "user_1" }, expires: "2026-01-01" });

    const wrapped = withV3ApiWrapper({
      auth: "both",
      action: "created",
      targetType: "survey",
      handler: async () => {
        throw new Error("boom");
      },
    });

    await wrapped(
      new NextRequest("http://localhost/api/v3/surveys", {
        method: "POST",
        headers: { ...SAME_ORIGIN_HEADERS, "x-request-id": "req-audit" },
      }),
      {}
    );

    expect(mockQueueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failure", eventId: "req-audit" })
    );
  });
});

/**
 * There was no error reporting under `app/api/v3` before this. The tests matter more than usual
 * because the reporting is invisible in every response: nothing about a 500's body tells you whether
 * it reached Sentry, so a regression here is silent by construction.
 */
describe("cross-origin protection (ENG-3380, ENG-3984)", () => {
  const SESSION = {
    user: { id: "user_1", name: "Test", email: "t@example.com" },
    expires: "2026-01-01",
  };

  beforeEach(() => {
    vi.resetAllMocks();
    mockGetSession.mockResolvedValue(null);
    mockAuthenticateRequest.mockResolvedValue(null);
  });

  const write = (headers: Record<string, string>, method = "POST") =>
    new NextRequest("http://localhost/api/internal/things", { method, headers });

  test("lets a server call an allowCrossOrigin pre-login route with no Origin, as a webhook sender does", async () => {
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const wrapped = withV3ApiWrapper({ auth: "none", allowCrossOrigin: true, rateLimit: false, handler });

    const response = await wrapped(write({}), {});

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  test.each(["session", "apiKey", "both"] as const)(
    "refuses allowCrossOrigin on an auth: %s route when the module loads",
    (auth) => {
      expect(() =>
        withV3ApiWrapper({ auth, allowCrossOrigin: true, handler: async () => Response.json({}) })
      ).toThrow("allowCrossOrigin is only for auth");
    }
  );

  test("refuses a cross-site pre-login write before reading its body, however large", async () => {
    const handler = vi.fn(async () => Response.json({ ok: true }));
    let bodyRead = false;
    const request = new NextRequest("http://localhost/api/internal/password-resets", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site", "content-type": "application/json" },
      // No buffer, so `pull` runs only when something reads the body (the default buffer pulls one chunk up front).
      body: new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            bodyRead = true;
            controller.enqueue(new Uint8Array(64 * 1024));
          },
        },
        { highWaterMark: 0 }
      ),
      duplex: "half",
    });

    const response = await withV3ApiWrapper({ auth: "none", bodyLimitBytes: 1024, handler })(request, {});

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("Cross-origin requests are not allowed.");
    expect(handler).not.toHaveBeenCalled();
    expect(bodyRead).toBe(false);
  });

  test.each([
    ["Sec-Fetch-Site: same-site (a sibling subdomain)", { "sec-fetch-site": "same-site" }],
    ["Sec-Fetch-Site: cross-site", { "sec-fetch-site": "cross-site" }],
    ["neither Sec-Fetch-Site nor Origin", {}],
    ["Origin: null", { origin: "null" }],
  ])(
    "refuses a session write carrying %s, before the handler or the rate limiter run",
    async (_label, headers) => {
      const { applyRateLimit } = await import("@/modules/core/rate-limit/helpers");
      mockGetSession.mockResolvedValue(SESSION);
      const handler = vi.fn(async () => Response.json({ ok: true }));
      const wrapped = withV3ApiWrapper({ auth: "session", action: "deleted", targetType: "survey", handler });

      const response = await wrapped(write({ "x-request-id": "req-csrf", ...headers }), {});

      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(
        expect.objectContaining({ code: "forbidden", requestId: "req-csrf" })
      );
      expect(handler).not.toHaveBeenCalled();
      expect(applyRateLimit).not.toHaveBeenCalled();
      expect(mockQueueAuditEvent).not.toHaveBeenCalled();
      expect(mockLoggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({ reason: expect.any(String) }),
        "V3 API refused a cross-origin request"
      );
    }
  );

  test("lets a same-origin session write through", async () => {
    mockGetSession.mockResolvedValue(SESSION);
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const wrapped = withV3ApiWrapper({ auth: "session", handler });

    const response = await wrapped(write(SAME_ORIGIN_HEADERS), {});

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  test("lets a session read through with no browser headers at all", async () => {
    mockGetSession.mockResolvedValue(SESSION);
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const wrapped = withV3ApiWrapper({ auth: "session", handler });

    const response = await wrapped(new NextRequest("http://localhost/api/internal/things"), {});

    expect(response.status).toBe(200);
  });

  test("applies to a session caller on a route that also takes API keys", async () => {
    mockGetSession.mockResolvedValue(SESSION);
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const wrapped = withV3ApiWrapper({ auth: "both", handler });

    const response = await wrapped(write({ "sec-fetch-site": "cross-site" }, "PATCH"), {});

    expect(response.status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });

  test("leaves API-key requests alone: a key carries no ambient credential to forge", async () => {
    mockAuthenticateRequest.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      workspacePermissions: [],
    });
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const wrapped = withV3ApiWrapper({ auth: "both", handler });

    const response = await wrapped(write({ "x-api-key": "fbk_test" }, "DELETE"), {});

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  test("applies to unauthenticated pre-login routes too (login CSRF)", async () => {
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const wrapped = withV3ApiWrapper({ auth: "none", handler });

    const refused = await wrapped(write({ "sec-fetch-site": "cross-site" }), {});
    const allowed = await wrapped(write(SAME_ORIGIN_HEADERS), {});

    expect(refused.status).toBe(403);
    expect(allowed.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  test("still answers 401, not 403, when a session route gets no session at all", async () => {
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const wrapped = withV3ApiWrapper({ auth: "session", handler });

    const response = await wrapped(write({ "sec-fetch-site": "cross-site" }), {});

    expect(response.status).toBe(401);
  });
});

describe("5xx reporting", () => {
  const reported = () => vi.mocked(reportApiError).mock.calls.map(([c]) => c);

  beforeEach(() => {
    vi.mocked(reportApiError).mockClear();
    mockGetSession.mockResolvedValue({ user: { id: "user_1" }, expires: "2026-01-01" });
  });

  /**
   * The path that would otherwise be missed. A v3 operation returns its problem response rather than
   * throwing — it must, because the MCP server calls it directly with no wrapper — so a `catch`-only
   * hook would see almost no real failure.
   */
  test("reports a 500 the handler returned rather than threw", async () => {
    const route = withV3ApiWrapper({
      auth: "session",
      handler: async () => Response.json({ title: "Internal Server Error" }, { status: 500 }),
    });

    const response = await route(new NextRequest("http://localhost/api/v3/things"), {});

    expect(reported()).toHaveLength(1);
    expect(reported()[0]).toMatchObject({ status: 500, apiVersion: "v3" });
    // Reporting must be a pure observation: the caller's body reaches them untouched. Without this
    // the test passes even if the reporter consumed or replaced the response.
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ title: "Internal Server Error" });
  });

  /** The thrown path carries the original error, which is what gives Sentry a stack. */
  test("reports a thrown error, passing the error itself", async () => {
    const boom = new Error("kaboom");
    const route = withV3ApiWrapper({
      auth: "session",
      handler: async () => {
        throw boom;
      },
    });

    const response = await route(new NextRequest("http://localhost/api/v3/things"), {});

    expect(response.status).toBe(500);
    expect(reported()).toHaveLength(1);
    expect(reported()[0]).toMatchObject({ status: 500, apiVersion: "v3", error: boom });
  });

  /**
   * 503 sits in this list rather than with the 5xx above because in v3 it is not a fault: it means the
   * capability is not enabled on this deployment, and a transient outage is a 502. Without this row a
   * self-hoster running without Hub or AI configured raises a Sentry error on every such request.
   */
  test.each([
    ["a success", 200],
    ["a client error", 400],
    ["a forbidden", 403],
    ["a not-configured 503", 503],
  ])("stays silent on %s — Sentry is for 5xx only", async (_label, status) => {
    const route = withV3ApiWrapper({
      auth: "session",
      handler: async () => new Response(null, { status }),
    });

    await route(new NextRequest("http://localhost/api/v3/things"), {});

    expect(reported()).toHaveLength(0);
  });

  /**
   * The other half of skipping 503: a transient upstream failure is a 502 in v3, and that still has to
   * reach Sentry. Without this the 503 exclusion could quietly widen to every dependency problem.
   */
  test("still reports a 502 — an outage is a fault, unlike a 503", async () => {
    const route = withV3ApiWrapper({
      auth: "session",
      handler: async () => Response.json({ title: "Bad Gateway" }, { status: 502 }),
    });

    await route(new NextRequest("http://localhost/api/v3/things"), {});

    expect(reported()).toHaveLength(1);
    expect(reported()[0]).toMatchObject({ status: 502, apiVersion: "v3" });
  });

  /** Observability must never change what the caller gets back. */
  test("a reporter failure does not affect the response", async () => {
    vi.mocked(reportApiError).mockImplementationOnce(() => {
      throw new Error("sentry is down");
    });
    const route = withV3ApiWrapper({
      auth: "session",
      // Deliberately 502, not 503: a 503 never reaches the reporter now, so this would assert nothing.
      handler: async () => Response.json({ x: 1 }, { status: 502 }),
    });

    const response = await route(new NextRequest("http://localhost/api/v3/things"), {});

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({ x: 1 });
  });
});

describe("formatZodIssues — the reference a refusal names (ENG-7264)", () => {
  // `POST /api/v3/surveys` parses its body in the wrapper, so this formatter, not the survey one, shapes
  // that 400: a create must name the reference a fill could not resolve, as a PATCH does.
  test("carries the identifier, reference type and missing id of a custom issue", () => {
    const body = z.object({ copy: z.string() }).superRefine((_value, ctx) => {
      ctx.addIssue({
        code: "custom",
        path: ["copy"],
        message: 'copies its options from "nowhere", which does not exist',
        params: {
          code: "dangling_reference",
          identifier: "copy",
          referenceType: "element",
          missingId: "nowhere",
        },
      });
    });
    const parsed = body.safeParse({ copy: "x" });
    if (parsed.success) throw new Error("expected the refinement to reject");

    expect(formatZodIssues(parsed.error, "body")).toEqual([
      {
        name: "copy",
        reason: 'copies its options from "nowhere", which does not exist',
        code: "dangling_reference",
        identifier: "copy",
        referenceType: "element",
        missingId: "nowhere",
      },
    ]);
  });
});

/**
 * `formatZodIssues` changed every v3 400 — an unsupported key is now named instead of the body — and
 * nothing exercised it. The one "Unsupported field" case in this file builds a `custom` issue through
 * `superRefine`, which never reaches the expansion, so reverting the function to Zod's base `map`
 * kept the suite green.
 *
 * Driven through a real `.strict()` parse rather than a hand-built issue: the expansion reads
 * `issue.keys`, which Zod populates and a fixture would only assert the shape of.
 */
describe("formatZodIssues — the unknown-key expansion", () => {
  const strictBody = z.object({ kept: z.string() }).strict();

  const issuesFor = (value: Record<string, unknown>) => {
    const parsed = strictBody.safeParse(value);
    if (parsed.success) throw new Error("expected the strict parse to reject");
    return formatZodIssues(parsed.error, "body");
  };

  test("names each unknown key instead of the body", () => {
    const params = issuesFor({ kept: "x", extra: 1, alsoExtra: 2 });

    expect(params).toEqual([
      { name: "extra", reason: "Unsupported field 'extra'", code: "unsupported_field" },
      { name: "alsoExtra", reason: "Unsupported field 'alsoExtra'", code: "unsupported_field" },
    ]);
  });

  test("stops at 20 keys and says how many it did not list", () => {
    const value: Record<string, unknown> = { kept: "x" };
    for (let i = 0; i < 25; i += 1) value[`extra${i}`] = i;

    const params = issuesFor(value);

    // 20 named, plus one summary — the list is caller-controlled and reaches both the body and the log.
    expect(params).toHaveLength(21);
    expect(params.at(-1)).toEqual({
      name: "body",
      reason: "5 further unsupported fields were not listed",
      code: "unsupported_field",
    });
  });

  test("a nested object's keys are reported under their path", () => {
    const nested = z.object({ meta: z.object({ kept: z.string() }).strict() }).strict();
    const parsed = nested.safeParse({ meta: { kept: "x", extra: 1 } });
    if (parsed.success) throw new Error("expected the strict parse to reject");

    expect(formatZodIssues(parsed.error, "body")).toEqual([
      { name: "meta.extra", reason: "Unsupported field 'extra'", code: "unsupported_field" },
    ]);
  });

  test("an issue carrying no key list still produces a param", () => {
    // The fallback exists so an empty list cannot leave a 400 with no `invalid_params` at all.
    const params = formatZodIssues(
      { issues: [{ code: "unrecognized_keys", path: [], message: "Unrecognized key" }] } as never,
      "body"
    );

    expect(params).toEqual([{ name: "body", reason: "Unrecognized key", code: "unsupported_field" }]);
  });

  test("lists at most 50 problems and counts the rest (ENG-3384)", () => {
    // One Zod issue per bad element: the shape a junk array produces once it is under the array cap.
    const parsed = z
      .array(z.number())
      .safeParse(Array.from({ length: V3_INVALID_PARAMS_MAX + 10 }, () => "x"));
    if (parsed.success) throw new Error("expected the parse to reject");

    const params = formatZodIssues(parsed.error, "body");

    // The limit counts the summary: 49 problems listed, the 50th entry counts the other eleven.
    expect(params).toHaveLength(V3_INVALID_PARAMS_MAX);
    expect(params[0]).toMatchObject({ name: "0" });
    expect(params.at(-1)).toEqual({
      name: "body",
      reason: "11 further problems with this request were not reported; fix the ones above and retry",
    });
  });
});

describe("request array budget (ENG-3384)", () => {
  test("refuses an oversized array with one invalid_param before the body schema runs", async () => {
    let schemaRan = false;
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const wrapped = withV3ApiWrapper({
      auth: "none",
      schemas: {
        body: z.unknown().superRefine(() => {
          schemaRan = true;
        }),
      },
      handler,
    });

    const response = await wrapped(
      new NextRequest("http://localhost/api/v3/surveys", {
        method: "POST",
        headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json", "x-request-id": "req-budget" },
        body: JSON.stringify({
          blocks: [{ elements: Array.from({ length: V3_REQUEST_ARRAY_MAX_ITEMS + 1 }, () => 0) }],
        }),
      }),
      {}
    );

    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
    expect(schemaRan).toBe(false);
    await expect(response.json()).resolves.toMatchObject({
      requestId: "req-budget",
      invalid_params: [
        {
          name: "blocks.0.elements",
          reason: `Too big: expected array to have <=${V3_REQUEST_ARRAY_MAX_ITEMS} items`,
        },
      ],
    });
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 400,
        invalidParamCount: 1,
        invalidParamNames: ["blocks.0.elements"],
      }),
      "V3 API request validation failed"
    );
  });

  test("refuses a body nested past the cap before JSON.parse builds it", async () => {
    // Parsing is what a hostile body costs (15.5 MiB of `[[[…]]]` is ~470 MB parsed), so the budget
    // has to hold on the raw text.
    const deep = `{"a":${"[".repeat(V3_REQUEST_MAX_DEPTH)}0${"]".repeat(V3_REQUEST_MAX_DEPTH)}}`;
    const parse = vi.spyOn(JSON, "parse");
    const handler = vi.fn(async () => Response.json({ ok: true }));

    const response = await withV3ApiWrapper({ auth: "none", schemas: { body: z.unknown() }, handler })(
      new NextRequest("http://localhost/api/v3/surveys", {
        method: "POST",
        headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
        body: deep,
      }),
      {}
    );
    const parsedTheBody = parse.mock.calls.some(([text]) => text === deep);
    parse.mockRestore();

    expect(response.status).toBe(400);
    expect(parsedTheBody).toBe(false);
    expect(handler).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toMatchObject({
      invalid_params: [
        {
          name: "a.0.0.0.0.0.0.0.0.0.…",
          reason: `Too deep: expected the request to nest <=${V3_REQUEST_MAX_DEPTH} levels`,
        },
      ],
    });
  });

  // The workflows routes declare no body schema and hand `req` to a handler that reads it itself, so
  // the wrapper checks a clone and leaves the handler's stream intact.
  describe("a route without a body schema", () => {
    test("still refuses an oversized array before the handler reads the body", async () => {
      const handler = vi.fn(async () => Response.json({ ok: true }));

      const response = await withV3ApiWrapper({ auth: "none", handler })(
        new NextRequest("http://localhost/api/v3/workflows", {
          method: "POST",
          headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
          body: JSON.stringify({
            definition: { nodes: Array.from({ length: V3_REQUEST_ARRAY_MAX_ITEMS + 1 }, () => 0) },
          }),
        }),
        {}
      );

      expect(response.status).toBe(400);
      expect(handler).not.toHaveBeenCalled();
      await expect(response.json()).resolves.toMatchObject({
        invalid_params: [expect.objectContaining({ name: "definition.nodes" })],
      });
    });

    test("answers 413 to a body without content-length that exceeds the limit", async () => {
      const handler = vi.fn(async () => Response.json({ ok: true }));
      const oversized = new TextEncoder().encode(`{"a":"${"x".repeat(DEFAULT_REQUEST_BODY_LIMIT_BYTES)}"}`);

      const response = await withV3ApiWrapper({ auth: "none", handler })(
        new NextRequest("http://localhost/api/v3/workflows", {
          method: "POST",
          headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(oversized);
              controller.close();
            },
          }),
          duplex: "half",
        }),
        {}
      );

      expect(response.status).toBe(413);
      expect(handler).not.toHaveBeenCalled();
    });

    // ENG-6948: the preflight reads a clone, and cancelling one branch of a tee'd body never settles
    // while the other branch is open and the source still is. A hang must fail here, not stall the suite.
    // The header row sends too few bytes to cross the limit, so only the declared length can refuse it.
    const ROUTE_LIMIT = 4096;
    test.each([
      { limitSeenIn: "the bytes read", contentLength: {}, sent: `{"a":"${"x".repeat(ROUTE_LIMIT)}` },
      {
        limitSeenIn: "the Content-Length header",
        contentLength: { "Content-Length": String(ROUTE_LIMIT + 1) },
        sent: `{"a":"`,
      },
    ])(
      "answers 413 to an over-limit body whose source never closes, and releases the source ($limitSeenIn)",
      async ({ contentLength, sent }) => {
        const handler = vi.fn(async () => Response.json({ ok: true }));
        let sourceCancelled = false;
        // The source's shutdown stays pending until the test ends, so a 413 that waited on it never comes.
        let finishSourceShutdown = (): void => undefined;
        const sourceShutdown = new Promise<void>((resolve) => {
          finishSourceShutdown = resolve;
        });
        const request = new NextRequest("http://localhost/api/v3/workflows", {
          method: "POST",
          // The browser's same-origin header, so the refusal under test is the body limit, not the origin check.
          headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json", ...contentLength },
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(sent));
            },
            cancel() {
              sourceCancelled = true;
              return sourceShutdown;
            },
          }),
          duplex: "half",
        } as ConstructorParameters<typeof NextRequest>[1]);

        try {
          const response = await withV3ApiWrapper({ auth: "none", bodyLimitBytes: ROUTE_LIMIT, handler })(
            request,
            {}
          );

          expect(response.status).toBe(413);
          expect(handler).not.toHaveBeenCalled();
          await expect(response.json()).resolves.toMatchObject({
            code: "payload_too_large",
            detail: `Request body must not exceed ${ROUTE_LIMIT} bytes`,
          });
          await vi.waitFor(() => expect(sourceCancelled).toBe(true));
        } finally {
          finishSourceShutdown();
        }
      },
      2000
    );

    test("hands an acceptable body to the handler unread", async () => {
      const handler = vi.fn(async ({ req }: { req: NextRequest }) => Response.json(await req.json()));

      const response = await withV3ApiWrapper({ auth: "none", handler })(
        new NextRequest("http://localhost/api/v3/workflows", {
          method: "POST",
          headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Nudge", definition: { nodes: [{ id: "n1" }] } }),
        }),
        {}
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        name: "Nudge",
        definition: { nodes: [{ id: "n1" }] },
      });
    });

    test("leaves a body that is not JSON to the handler", async () => {
      const handler = vi.fn(async ({ req }: { req: NextRequest }) => new Response(await req.text()));

      const response = await withV3ApiWrapper({ auth: "none", handler })(
        new NextRequest("http://localhost/api/v3/workflows", {
          method: "POST",
          headers: SAME_ORIGIN_HEADERS,
          body: "not json",
        }),
        {}
      );

      expect(handler).toHaveBeenCalledTimes(1);
      await expect(response.text()).resolves.toBe("not json");
    });
  });
});

describe("per-route array budget (arrayBudget)", () => {
  const ROUTE_BUDGET = { maxItems: 5000, maxTotalElements: 6000 };
  const post = (body: unknown) =>
    new NextRequest("http://localhost/api/internal/contacts/imports", {
      method: "POST",
      headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const zeros = (length: number) => Array.from({ length }, () => 0);
  const echo = vi.fn(async () => Response.json({ ok: true }));
  const withBudget = (schemas?: { body: z.ZodTypeAny }) =>
    withV3ApiWrapper({ auth: "none", schemas, arrayBudget: ROUTE_BUDGET, handler: echo });

  test("lets an array up to the route's own cap through, and names that cap past it", async () => {
    const route = withBudget({ body: z.unknown() });

    const accepted = await route(post({ records: zeros(ROUTE_BUDGET.maxItems) }), {});
    const refused = await route(post({ records: zeros(ROUTE_BUDGET.maxItems + 1) }), {});

    expect(accepted.status).toBe(200);
    expect(refused.status).toBe(400);
    await expect(refused.json()).resolves.toMatchObject({
      invalid_params: [
        { name: "records", reason: `Too big: expected array to have <=${ROUTE_BUDGET.maxItems} items` },
      ],
    });
  });

  test("holds the whole body to the route's own element total", async () => {
    const route = withBudget({ body: z.unknown() });
    const half = ROUTE_BUDGET.maxTotalElements / 2;

    const accepted = await route(post({ a: zeros(half), b: zeros(half) }), {});
    const refused = await route(post({ a: zeros(half), b: zeros(half + 1) }), {});

    expect(accepted.status).toBe(200);
    expect(refused.status).toBe(400);
    await expect(refused.json()).resolves.toMatchObject({
      invalid_params: [
        {
          name: "b",
          reason: `Too big: expected the request to carry <=${ROUTE_BUDGET.maxTotalElements} array elements in total`,
        },
      ],
    });
  });

  test("applies to that route only: one without it keeps the default budget", async () => {
    const body = { records: zeros(V3_REQUEST_ARRAY_MAX_ITEMS + 1) };
    const defaultRoute = withV3ApiWrapper({ auth: "none", schemas: { body: z.unknown() }, handler: echo });

    expect((await withBudget({ body: z.unknown() })(post(body), {})).status).toBe(200);
    const refused = await defaultRoute(post(body), {});
    expect(refused.status).toBe(400);
    await expect(refused.json()).resolves.toMatchObject({
      invalid_params: [
        { name: "records", reason: `Too big: expected array to have <=${V3_REQUEST_ARRAY_MAX_ITEMS} items` },
      ],
    });
  });

  test("covers a route without a body schema too", async () => {
    const route = withBudget();

    expect((await route(post({ records: zeros(ROUTE_BUDGET.maxItems) }), {})).status).toBe(200);
    expect((await route(post({ records: zeros(ROUTE_BUDGET.maxItems + 1) }), {})).status).toBe(400);
  });

  test("never lifts the depth cap", async () => {
    const deep = `{"a":${"[".repeat(V3_REQUEST_MAX_DEPTH)}0${"]".repeat(V3_REQUEST_MAX_DEPTH)}}`;

    const response = await withBudget({ body: z.unknown() })(
      new NextRequest("http://localhost/api/internal/contacts/imports", {
        method: "POST",
        headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
        body: deep,
      }),
      {}
    );

    expect(response.status).toBe(400);
  });

  test.each([
    { maxItems: 0, maxTotalElements: 10 },
    { maxItems: 10, maxTotalElements: -1 },
    { maxItems: 1.5, maxTotalElements: 10 },
    { maxItems: 10, maxTotalElements: Number.POSITIVE_INFINITY },
  ])("refuses to build a route with arrayBudget %o", (arrayBudget) => {
    expect(() =>
      withV3ApiWrapper({ auth: "none", arrayBudget, handler: async () => new Response(null) })
    ).toThrow(/arrayBudget\.\w+ must be a positive integer/);
  });
});

describe("per-route body limit (bodyLimitBytes)", () => {
  const ROUTE_LIMIT = DEFAULT_REQUEST_BODY_LIMIT_BYTES * 2;

  /** A JSON body of exactly `bytes` bytes, as `{"a":"xxx…"}`. */
  const jsonBodyOfSize = (bytes: number) => `{"a":"${"x".repeat(bytes - 8)}"}`;

  /** No Content-Length: the limit has to be enforced while reading, not from the header. */
  const streamedPost = (body: string) =>
    new NextRequest("http://localhost/api/internal/surveys/import/stream", {
      method: "POST",
      headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(body));
          controller.close();
        },
      }),
      duplex: "half",
    });

  const declaredBodyRoute = (handler: Parameters<typeof withV3ApiWrapper>[0]["handler"], limit?: number) =>
    withV3ApiWrapper({
      auth: "none",
      schemas: { body: z.object({ a: z.string() }) },
      ...(limit === undefined ? {} : { bodyLimitBytes: limit }),
      handler,
    });

  beforeEach(() => {
    vi.resetAllMocks();
  });

  test("a route without bodyLimitBytes still caps a streamed body at the 2 MB default", async () => {
    const handler = vi.fn(async () => Response.json({ ok: true }));

    const response = await declaredBodyRoute(handler)(
      streamedPost(jsonBodyOfSize(DEFAULT_REQUEST_BODY_LIMIT_BYTES + 1)),
      {}
    );

    expect(response.status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
  });

  test("accepts a body above the default when the route allows it", async () => {
    const handler = vi.fn(async ({ parsedInput }) => Response.json({ length: parsedInput.body.a.length }));
    const body = jsonBodyOfSize(DEFAULT_REQUEST_BODY_LIMIT_BYTES + 1024);

    const response = await declaredBodyRoute(handler, ROUTE_LIMIT)(streamedPost(body), {});

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ length: body.length - 8 });
  });

  test("refuses a streamed body one byte over the route's limit, naming that limit", async () => {
    const handler = vi.fn(async () => Response.json({ ok: true }));

    const response = await declaredBodyRoute(handler, ROUTE_LIMIT)(
      streamedPost(jsonBodyOfSize(ROUTE_LIMIT + 1)),
      {}
    );

    expect(response.status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toMatchObject({
      code: "payload_too_large",
      detail: `Request body must not exceed ${ROUTE_LIMIT} bytes`,
    });
  });

  test("refuses from the Content-Length header before reading the body", async () => {
    const handler = vi.fn(async () => Response.json({ ok: true }));

    const response = await declaredBodyRoute(handler, ROUTE_LIMIT)(
      new NextRequest("http://localhost/api/internal/surveys/import/stream", {
        method: "POST",
        body: "{}",
        headers: {
          ...SAME_ORIGIN_HEADERS,
          "Content-Type": "application/json",
          "Content-Length": String(ROUTE_LIMIT + 1),
        },
      }),
      {}
    );

    expect(response.status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
  });

  test("applies to a route without a body schema too", async () => {
    const handler = vi.fn(async ({ req }: { req: NextRequest }) =>
      Response.json({ size: (await req.text()).length })
    );
    const body = jsonBodyOfSize(DEFAULT_REQUEST_BODY_LIMIT_BYTES + 1024);
    const route = withV3ApiWrapper({ auth: "none", bodyLimitBytes: ROUTE_LIMIT, handler });

    const accepted = await route(streamedPost(body), {});
    const refused = await route(streamedPost(jsonBodyOfSize(ROUTE_LIMIT + 1)), {});

    expect(accepted.status).toBe(200);
    await expect(accepted.json()).resolves.toEqual({ size: body.length });
    expect(refused.status).toBe(413);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "refuses to build a route with bodyLimitBytes %s",
    (bodyLimitBytes) => {
      expect(() =>
        withV3ApiWrapper({ auth: "none", bodyLimitBytes, handler: async () => new Response(null) })
      ).toThrow(/bodyLimitBytes must be a positive integer/);
    }
  );
});

describe("per-route concurrency limit", () => {
  const sessionUser = { user: { id: "user_1" }, expires: "2099-01-01" };

  const postJson = (body: string) =>
    new NextRequest("http://localhost/api/internal/surveys/import/stream", {
      method: "POST",
      headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
      body,
    });

  /**
   * A JSON POST whose body counts how often the wrapper pulls from it, with no Content-Length (a chunked
   * upload). `highWaterMark: 0` keeps the stream from pulling on its own, so `pulls()` is 0 unless the
   * wrapper read the body. `gate` holds the first pull, like a client that sends its body slowly.
   */
  const countingPost = (body: string, gate?: Promise<void>) => {
    let pulls = 0;
    const request = new NextRequest("http://localhost/api/internal/surveys/import/stream", {
      method: "POST",
      headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
      body: new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            pulls += 1;
            await gate;
            controller.enqueue(new TextEncoder().encode(body));
            controller.close();
          },
        },
        { highWaterMark: 0 }
      ),
      duplex: "half",
    });
    return { request, pulls: () => pulls };
  };

  const limitedRoute = (
    limiter: ConcurrencyLimiter,
    handler: Parameters<typeof withV3ApiWrapper>[0]["handler"]
  ) =>
    withV3ApiWrapper({
      auth: "session",
      schemas: { body: z.object({ a: z.string() }) },
      concurrency: { limiter, retryAfterSeconds: 7 },
      handler,
    });

  beforeEach(() => {
    vi.resetAllMocks();
    mockGetSession.mockResolvedValue(sessionUser);
  });

  test("answers 503 capacity_reached with Retry-After when every slot is taken, before the body is read", async () => {
    const limiter = new ConcurrencyLimiter(1);
    const held = limiter.tryAcquire("someone_else");
    const handler = vi.fn(async () => Response.json({ ok: true }));

    // The slot is taken before the body is read, so a refused request buffers nothing: a malformed body
    // meets the limit too, and neither body is pulled.
    const malformed = countingPost("not json");
    const valid = countingPost('{"a":"x"}');
    const malformedResponse = await limitedRoute(limiter, handler)(malformed.request, {});
    const response = await limitedRoute(limiter, handler)(valid.request, {});

    expect(malformedResponse.status).toBe(503);
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("7");
    expect(handler).not.toHaveBeenCalled();
    expect(malformed.pulls()).toBe(0);
    expect(valid.pulls()).toBe(0);
    await expect(response.json()).resolves.toMatchObject({ code: "capacity_reached", status: 503 });
    if (held.ok) held.release();
  });

  test("answers 429 with Retry-After when the caller already holds its share, while others still get in", async () => {
    const limiter = new ConcurrencyLimiter(3, { maxPerKey: 1 });
    const mine = limiter.tryAcquire("user_1");
    const handler = vi.fn(async () => Response.json({ ok: true }));

    const response = await limitedRoute(limiter, handler)(postJson('{"a":"x"}'), {});

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("7");
    // Its own code, not the rate limit's: the caller waits for its own request rather than slowing down.
    await expect(response.json()).resolves.toMatchObject({ code: "concurrency_limit_reached" });
    expect(handler).not.toHaveBeenCalled();
    expect(limiter.tryAcquire("user_2").ok).toBe(true);
    if (mine.ok) mine.release();
  });

  test("answers 429 to a caller that already holds its share before reading its body", async () => {
    const limiter = new ConcurrencyLimiter(3, { maxPerKey: 1 });
    const mine = limiter.tryAcquire("user_1");
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const upload = countingPost('{"a":"x"}');

    const response = await limitedRoute(limiter, handler)(upload.request, {});

    expect(response.status).toBe(429);
    await expect(response.json()).resolves.toMatchObject({ code: "concurrency_limit_reached" });
    expect(upload.pulls()).toBe(0);
    expect(handler).not.toHaveBeenCalled();
    if (mine.ok) mine.release();
  });

  test("holds the slot while the body is still arriving, so a second upload is refused unread", async () => {
    const limiter = new ConcurrencyLimiter(3, { maxPerKey: 1 });
    let sendBody: (() => void) | undefined;
    const bodyArrives = new Promise<void>((resolve) => {
      sendBody = resolve;
    });
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const route = limitedRoute(limiter, handler);
    const slow = countingPost('{"a":"x"}', bodyArrives);

    const first = route(slow.request, {});
    await vi.waitFor(() => expect(slow.pulls()).toBe(1));
    expect(limiter.inFlight).toBe(1);

    const second = countingPost('{"a":"x"}');
    const refused = await route(second.request, {});
    expect(refused.status).toBe(429);
    expect(second.pulls()).toBe(0);

    sendBody?.();
    const response = await first;
    await response.text();

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(limiter.inFlight).toBe(0);
  });

  test.each([
    ["is not valid JSON", "not json", 400],
    ["fails the schema", '{"b":1}', 400],
    ["is over the body limit", `{"a":"${"x".repeat(DEFAULT_REQUEST_BODY_LIMIT_BYTES)}"}`, 413],
  ])("frees the slot when the body %s", async (_label, body, status) => {
    const limiter = new ConcurrencyLimiter(1);
    const handler = vi.fn(async () => Response.json({ ok: true }));

    const response = await limitedRoute(limiter, handler)(countingPost(body).request, {});

    expect(response.status).toBe(status);
    expect(handler).not.toHaveBeenCalled();
    expect(limiter.inFlight).toBe(0);
  });

  test("takes no slot, and is never refused for one, when appliesTo says the request is cheap", async () => {
    const limiter = new ConcurrencyLimiter(1);
    const held = limiter.tryAcquire("someone_else");
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const route = withV3ApiWrapper({
      auth: "session",
      schemas: { body: z.object({ a: z.string() }) },
      concurrency: {
        limiter,
        retryAfterSeconds: 7,
        appliesTo: (req) => req.nextUrl.searchParams.get("cheap") !== "true",
      },
      handler,
    });
    const post = (query: string) =>
      new NextRequest(`http://localhost/api/internal/surveys/import/stream${query}`, {
        method: "POST",
        headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
        body: '{"a":"x"}',
      });

    expect((await route(post("?cheap=true"), {})).status).toBe(200);
    expect(limiter.inFlight).toBe(1);
    expect((await route(post(""), {})).status).toBe(503);
    if (held.ok) held.release();
  });

  test("does not take a slot for an unauthenticated or rate-limited request", async () => {
    const { applyRateLimit } = await import("@/modules/core/rate-limit/helpers");
    const limiter = new ConcurrencyLimiter(1);
    const route = limitedRoute(limiter, async () => Response.json({ ok: true }));

    mockGetSession.mockResolvedValueOnce(null);
    expect((await route(postJson('{"a":"x"}'), {})).status).toBe(401);

    vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("slow down", 60));
    expect((await route(postJson('{"a":"x"}'), {})).status).toBe(429);

    expect(limiter.inFlight).toBe(0);
  });

  test("refuses a rate-limited caller for its rate limit even when every slot is taken", async () => {
    // The rate limit answers first: a caller over it hears 429 and when to retry, not that the server
    // is busy, and never takes a slot it was not going to use.
    const { applyRateLimit } = await import("@/modules/core/rate-limit/helpers");
    const limiter = new ConcurrencyLimiter(1);
    const held = limiter.tryAcquire("someone_else");
    vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("slow down", 60));

    const upload = countingPost('{"a":"x"}');

    const response = await limitedRoute(limiter, async () => Response.json({ ok: true }))(upload.request, {});

    expect(response.status).toBe(429);
    await expect(response.json()).resolves.toMatchObject({ code: "too_many_requests" });
    expect(upload.pulls()).toBe(0);
    if (held.ok) held.release();
  });

  test("frees the slot after a plain response, and after a request that fails validation", async () => {
    const limiter = new ConcurrencyLimiter(1);
    const route = limitedRoute(limiter, async () => Response.json({ ok: true }));

    const ok = await route(postJson('{"a":"x"}'), {});
    await ok.text();
    const invalid = await route(postJson('{"b":1}'), {});

    expect(ok.status).toBe(200);
    expect(invalid.status).toBe(400);
    expect(limiter.inFlight).toBe(0);
  });

  test("frees the slot when the handler throws", async () => {
    const limiter = new ConcurrencyLimiter(1);
    const route = limitedRoute(limiter, async () => {
      throw new Error("boom");
    });

    const response = await route(postJson('{"a":"x"}'), {});

    expect(response.status).toBe(500);
    expect(limiter.inFlight).toBe(0);
  });

  test("keeps the slot while a streamed body is still being sent, and frees it at the end", async () => {
    const limiter = new ConcurrencyLimiter(1);
    let finish: (() => void) | undefined;
    const route = limitedRoute(
      limiter,
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"type":"start"}\n'));
              finish = () => controller.close();
            },
          })
        )
    );

    const streaming = await route(postJson('{"a":"x"}'), {});
    const whileStreaming = await route(postJson('{"a":"x"}'), {});
    const read = streaming.text();
    finish?.();
    await read;

    expect(whileStreaming.status).toBe(503);
    expect(limiter.inFlight).toBe(0);
  });

  test("frees the slot when the client cancels the stream", async () => {
    const limiter = new ConcurrencyLimiter(1);
    const route = limitedRoute(
      limiter,
      async () => new Response(new ReadableStream<Uint8Array>({ pull() {} }))
    );

    const streaming = await route(postJson('{"a":"x"}'), {});
    expect(limiter.inFlight).toBe(1);
    await streaming.body?.cancel();

    expect(limiter.inFlight).toBe(0);
  });

  test("frees the slot when the client disconnects, even though nobody reads or cancels the body", async () => {
    // Next returns early from piping a body to a response the client already closed: it neither reads
    // nor cancels it. The request signal is the only thing that fires.
    const limiter = new ConcurrencyLimiter(1);
    const client = new AbortController();
    const route = limitedRoute(
      limiter,
      async () => new Response(new ReadableStream<Uint8Array>({ pull() {} }))
    );

    const response = await route(
      new NextRequest("http://localhost/api/internal/surveys/import/stream", {
        method: "POST",
        headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
        body: '{"a":"x"}',
        signal: client.signal,
      }),
      {}
    );
    expect(response.status).toBe(200);
    expect(limiter.inFlight).toBe(1);

    client.abort();

    expect(limiter.inFlight).toBe(0);
  });

  test("a client that hangs up early keeps its slot until the handler is done with the request", async () => {
    // Freeing the slot on the abort itself would let a client open a request, hang up straight away and
    // open the next, each leaving a body parse and handler running past the limit.
    const limiter = new ConcurrencyLimiter(1);
    const client = new AbortController();
    let finishHandler: (() => void) | undefined;
    let handlerStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      handlerStarted = resolve;
    });
    const route = limitedRoute(limiter, async () => {
      handlerStarted?.();
      await new Promise<void>((resolve) => {
        finishHandler = resolve;
      });
      return new Response(new ReadableStream<Uint8Array>({ pull() {} }));
    });

    const pending = route(
      new NextRequest("http://localhost/api/internal/surveys/import/stream", {
        method: "POST",
        headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
        body: '{"a":"x"}',
        signal: client.signal,
      }),
      {}
    );
    await started;
    client.abort();

    expect(limiter.inFlight).toBe(1);
    expect((await route(postJson('{"a":"x"}'), {})).status).toBe(503);

    finishHandler?.();
    await pending;

    expect(limiter.inFlight).toBe(0);
  });

  test("frees the slot when the response cannot be handed to its body", async () => {
    // A locked body cannot be wrapped. Rare, but the slot would otherwise stay taken until a restart.
    const limiter = new ConcurrencyLimiter(1);
    const route = limitedRoute(limiter, async () => {
      const locked = new Response(new ReadableStream<Uint8Array>({ pull() {} }), {
        headers: { "X-Request-Id": "req_locked" },
      });
      locked.body?.getReader();
      return locked;
    });

    const response = await route(postJson('{"a":"x"}'), {});

    expect(response.status).toBe(500);
    expect(limiter.inFlight).toBe(0);
  });

  test("a disconnect after the body settled releases nothing twice", async () => {
    const limiter = new ConcurrencyLimiter(1);
    const client = new AbortController();
    const route = limitedRoute(limiter, async () => Response.json({ ok: true }));

    const response = await route(
      new NextRequest("http://localhost/api/internal/surveys/import/stream", {
        method: "POST",
        headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
        body: '{"a":"x"}',
        signal: client.signal,
      }),
      {}
    );
    await response.text();
    const other = limiter.tryAcquire("someone_else");
    client.abort();

    expect(limiter.inFlight).toBe(1);
    if (other.ok) other.release();
  });

  test.each([0, -3, 1.5])("refuses to build a route with retryAfterSeconds %s", (retryAfterSeconds) => {
    expect(() =>
      withV3ApiWrapper({
        auth: "session",
        concurrency: { limiter: new ConcurrencyLimiter(1), retryAfterSeconds },
        handler: async () => new Response(null),
      })
    ).toThrow(/retryAfterSeconds must be a positive integer/);
  });
});

describe("multipart form bodies (schemas.formData)", () => {
  const ROUTE_LIMIT = 64 * 1024;
  const URL_PATH = "http://localhost/api/internal/surveys/import/stream";

  const ZUpload = z.strictObject({ workspaceId: z.string().min(1), file: z.instanceof(File) });

  const uploadRoute = (handler: Parameters<typeof withV3ApiWrapper>[0]["handler"]) =>
    withV3ApiWrapper({ auth: "none", bodyLimitBytes: ROUTE_LIMIT, schemas: { formData: ZUpload }, handler });

  /** The bytes and `Content-Type` (with its boundary) a browser sends for `form`. */
  const encodeForm = async (form: FormData) => {
    const request = new Request(URL_PATH, { method: "POST", body: form });
    return {
      bytes: new Uint8Array(await request.arrayBuffer()),
      contentType: request.headers.get("content-type") as string,
    };
  };

  /** No Content-Length, like a chunked upload: any limit has to hold while the body streams in. */
  const streamedPost = (bytes: Uint8Array, headers: Record<string, string>) =>
    new NextRequest(URL_PATH, {
      method: "POST",
      headers: { ...SAME_ORIGIN_HEADERS, ...headers },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
      duplex: "half",
    });

  const form = (fields: [string, string | File][]) => {
    const data = new FormData();
    for (const [name, value] of fields) data.append(name, value);
    return data;
  };

  const file = (content: string, name = "survey.qsf") => new File([content], name, { type: "text/plain" });

  beforeEach(() => {
    vi.resetAllMocks();
  });

  test("parses a multipart body with one file and hands its fields to the handler", async () => {
    const handler = vi.fn(async ({ parsedInput }) =>
      Response.json({
        workspaceId: parsedInput.formData.workspaceId,
        name: parsedInput.formData.file.name,
        content: await parsedInput.formData.file.text(),
      })
    );
    const { bytes, contentType } = await encodeForm(
      form([
        ["workspaceId", "ws_1"],
        ["file", file('{"SurveyEntry":{}}')],
      ])
    );

    // Streamed without a Content-Length: the route never asks for one (no 411).
    const response = await uploadRoute(handler)(streamedPost(bytes, { "Content-Type": contentType }), {});

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      workspaceId: "ws_1",
      name: "survey.qsf",
      content: '{"SurveyEntry":{}}',
    });
  });

  test.each([
    ["a JSON body", "application/json"],
    ["a urlencoded form", "application/x-www-form-urlencoded"],
    ["no Content-Type", null],
  ])("answers 415 for %s, saying what it takes", async (_label, contentType) => {
    const handler = vi.fn(async () => Response.json({ ok: true }));

    const response = await uploadRoute(handler)(
      new NextRequest(URL_PATH, {
        method: "POST",
        body: '{"workspaceId":"ws_1"}',
        headers: contentType ? { ...SAME_ORIGIN_HEADERS, "Content-Type": contentType } : SAME_ORIGIN_HEADERS,
      }),
      {}
    );

    expect(response.status).toBe(415);
    expect(response.headers.get("Content-Type")).toBe("application/problem+json");
    expect(response.headers.get("Accept-Post")).toBe("multipart/form-data");
    await expect(response.json()).resolves.toMatchObject({ code: "unsupported_media_type" });
    expect(handler).not.toHaveBeenCalled();
  });

  test.each<[string, [string, string | File][], string]>([
    ["no file", [["workspaceId", "ws_1"]], "file"],
    [
      "two file parts",
      [
        ["workspaceId", "ws_1"],
        ["file", file("a")],
        ["file", file("b")],
      ],
      "file",
    ],
    [
      "a field it does not take",
      [
        ["workspaceId", "ws_1"],
        ["file", file("a")],
        ["fileName", "other.qsf"],
      ],
      "fileName",
    ],
    [
      "a file where text belongs",
      [
        ["workspaceId", file("ws_1")],
        ["file", file("a")],
      ],
      "workspaceId",
    ],
  ])("answers 400 for %s, naming the field", async (_label, fields, name) => {
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const { bytes, contentType } = await encodeForm(form(fields));

    const response = await uploadRoute(handler)(streamedPost(bytes, { "Content-Type": contentType }), {});

    expect(response.status).toBe(400);
    expect(response.headers.get("Content-Type")).toBe("application/problem+json");
    await expect(response.json()).resolves.toMatchObject({
      invalid_params: [expect.objectContaining({ name })],
    });
    expect(handler).not.toHaveBeenCalled();
  });

  test("answers 400 for a multipart body that does not parse", async () => {
    const handler = vi.fn(async () => Response.json({ ok: true }));

    const response = await uploadRoute(handler)(
      streamedPost(new TextEncoder().encode("--other\r\nnot a part\r\n"), {
        "Content-Type": "multipart/form-data; boundary=expected",
      }),
      {}
    );

    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });

  test("refuses from Content-Length before reading, and while streaming past the limit without one", async () => {
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const { bytes, contentType } = await encodeForm(
      form([
        ["workspaceId", "ws_1"],
        ["file", file("x".repeat(ROUTE_LIMIT))],
      ])
    );

    const declared = await uploadRoute(handler)(
      new NextRequest(URL_PATH, {
        method: "POST",
        body: "--x--",
        headers: {
          ...SAME_ORIGIN_HEADERS,
          "Content-Type": contentType,
          "Content-Length": String(ROUTE_LIMIT + 1),
        },
      }),
      {}
    );
    const streamed = await uploadRoute(handler)(streamedPost(bytes, { "Content-Type": contentType }), {});

    for (const response of [declared, streamed]) {
      expect(response.status).toBe(413);
      await expect(response.json()).resolves.toMatchObject({
        code: "payload_too_large",
        detail: `Request body must not exceed ${ROUTE_LIMIT} bytes`,
      });
    }
    expect(handler).not.toHaveBeenCalled();
  });

  test("refuses to build a route that declares both a JSON body and a form", () => {
    expect(() =>
      withV3ApiWrapper({
        auth: "none",
        schemas: { body: z.object({}), formData: ZUpload },
        handler: async () => new Response(null),
      })
    ).toThrow(/either a body or a formData schema/);
  });
});

describe("cross-origin session writes (ENG-3380)", () => {
  const session = { user: { id: "user_1", name: "T", email: "t@example.com" }, expires: "2099-01-01" };
  const body = z.object({ a: z.string() });

  const call = (headers: Record<string, string>, method = "POST", rawBody: string | null = '{"a":"b"}') => {
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const wrapped = withV3ApiWrapper({ auth: "both", schemas: { body }, handler });
    const req = new NextRequest("http://localhost/api/v3/things", {
      method,
      headers,
      ...(rawBody === null ? {} : { body: rawBody }),
    });
    return { handler, response: wrapped(req, {}) };
  };

  beforeEach(() => {
    vi.resetAllMocks();
    mockGetSession.mockResolvedValue(session);
    mockAuthenticateRequest.mockResolvedValue(null);
  });

  test("a session POST from a sibling site is refused with a 403 problem before the rate limit and handler", async () => {
    const { handler, response } = call({ "sec-fetch-site": "same-site", "content-type": "application/json" });
    const res = await response;

    expect(res.status).toBe(403);
    expect(res.headers.get("content-type")).toContain("application/problem+json");
    expect(await res.json()).toMatchObject({ status: 403, code: "forbidden" });
    expect(handler).not.toHaveBeenCalled();
    expect(vi.mocked(applyRateLimit)).not.toHaveBeenCalled();
  });

  test("a session POST with a foreign Origin and no Sec-Fetch-Site is refused", async () => {
    const { handler, response } = call({
      origin: "https://evil.example",
      "content-type": "application/json",
    });
    expect((await response).status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });

  test("a same-origin session POST reaches the handler, with a charset on the content type", async () => {
    const { handler, response } = call({
      "sec-fetch-site": "same-origin",
      "content-type": "application/json; charset=utf-8",
    });
    expect((await response).status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  test("a session POST declaring a JSON body as text/plain is refused with 415", async () => {
    const { handler, response } = call({ "sec-fetch-site": "same-origin", "content-type": "text/plain" });
    const res = await response;
    expect(res.status).toBe(415);
    expect(res.headers.get("accept-post")).toBe("application/json");
    expect(handler).not.toHaveBeenCalled();
  });

  test("a session GET is never checked", async () => {
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const wrapped = withV3ApiWrapper({ auth: "both", handler });
    const res = await wrapped(
      new NextRequest("http://localhost/api/v3/things", { headers: { "sec-fetch-site": "cross-site" } }),
      {}
    );
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  test("an API-key request carries no cookie and is not checked", async () => {
    mockGetSession.mockResolvedValue(null);
    mockAuthenticateRequest.mockResolvedValue({ type: "apiKey", apiKeyId: "key_1" });
    const { handler, response } = call({
      "x-api-key": "k",
      "sec-fetch-site": "cross-site",
      origin: "https://evil.example",
      "content-type": "text/plain",
    });
    expect((await response).status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
