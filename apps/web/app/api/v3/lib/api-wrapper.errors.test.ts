import {
  mockAuthenticateRequest,
  mockGetSession,
  mockLoggerWarn,
  mockQueueAuditEvent,
} from "./__mocks__/api-wrapper-setup";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { ResourceNotFoundError, TooManyRequestsError } from "@formbricks/types/errors";
import { SAME_ORIGIN_HEADERS, okResponse } from "@/app/api/v3/lib/test-utils";
import { reportApiError } from "@/app/lib/api/api-error-reporter";
import { formatZodIssues, withV3ApiWrapper } from "./api-wrapper";

describe("withV3ApiWrapper", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockGetSession.mockResolvedValue(null);
    mockAuthenticateRequest.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  test("preserves machine-readable validation metadata from Zod issues", async () => {
    const handler = vi.fn(okResponse);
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
      handler: okResponse,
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

    const handler = vi.fn(okResponse);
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
      handler: () => Promise.reject(new Error("boom")),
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
      handler: () => Promise.reject(new ResourceNotFoundError("Survey", "survey_secret")),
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
      handler: () => Promise.reject(new Error("boom")),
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
    const handler = vi.fn(okResponse);
    const wrapped = withV3ApiWrapper({ auth: "none", allowCrossOrigin: true, rateLimit: false, handler });

    const response = await wrapped(write({}), {});

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  test.each(["session", "apiKey", "both"] as const)(
    "refuses allowCrossOrigin on an auth: %s route when the module loads",
    (auth) => {
      expect(() =>
        withV3ApiWrapper({ auth, allowCrossOrigin: true, handler: () => Promise.resolve(Response.json({})) })
      ).toThrow("allowCrossOrigin is only for auth");
    }
  );

  test("refuses a cross-site pre-login write before reading its body, however large", async () => {
    const handler = vi.fn(okResponse);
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
      const handler = vi.fn(okResponse);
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
    const handler = vi.fn(okResponse);
    const wrapped = withV3ApiWrapper({ auth: "session", handler });

    const response = await wrapped(write(SAME_ORIGIN_HEADERS), {});

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  test("lets a session read through with no browser headers at all", async () => {
    mockGetSession.mockResolvedValue(SESSION);
    const handler = vi.fn(okResponse);
    const wrapped = withV3ApiWrapper({ auth: "session", handler });

    const response = await wrapped(new NextRequest("http://localhost/api/internal/things"), {});

    expect(response.status).toBe(200);
  });

  test("applies to a session caller on a route that also takes API keys", async () => {
    mockGetSession.mockResolvedValue(SESSION);
    const handler = vi.fn(okResponse);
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
    const handler = vi.fn(okResponse);
    const wrapped = withV3ApiWrapper({ auth: "both", handler });

    const response = await wrapped(write({ "x-api-key": "fbk_test" }, "DELETE"), {});

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  test("applies to unauthenticated pre-login routes too (login CSRF)", async () => {
    const handler = vi.fn(okResponse);
    const wrapped = withV3ApiWrapper({ auth: "none", handler });

    const refused = await wrapped(write({ "sec-fetch-site": "cross-site" }), {});
    const allowed = await wrapped(write(SAME_ORIGIN_HEADERS), {});

    expect(refused.status).toBe(403);
    expect(allowed.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  test("still answers 401, not 403, when a session route gets no session at all", async () => {
    const handler = vi.fn(okResponse);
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
      handler: () => Promise.resolve(Response.json({ title: "Internal Server Error" }, { status: 500 })),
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
      handler: () => Promise.reject(boom),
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
      handler: () => Promise.resolve(new Response(null, { status })),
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
      handler: () => Promise.resolve(Response.json({ title: "Bad Gateway" }, { status: 502 })),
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
      handler: () => Promise.resolve(Response.json({ x: 1 }, { status: 502 })),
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
