import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { logger } from "@formbricks/logger";
import type { TAuthenticationApiKey } from "@formbricks/types/auth";
import { err, ok } from "@formbricks/types/error-handlers";
import { DEFAULT_REQUEST_BODY_LIMIT_BYTES } from "@/app/lib/api/request-body";
import { getRequestHeaders } from "@/lib/request-scope";
import { apiWrapper } from "@/modules/api/v2/auth/api-wrapper";
import { authenticateRequest } from "@/modules/api/v2/auth/authenticate-request";
import { handleApiError } from "@/modules/api/v2/lib/utils";
import { checkRateLimit } from "@/modules/core/rate-limit/rate-limit";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";

vi.mock("../authenticate-request", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/modules/core/rate-limit/rate-limit", () => ({
  checkRateLimit: vi.fn(),
}));

vi.mock("@/modules/core/rate-limit/rate-limit-configs", () => ({
  rateLimitConfigs: {
    api: {
      v2: { interval: 60, allowedPerInterval: 100, namespace: "api:v2" },
    },
  },
}));

vi.mock("@/modules/api/v2/lib/utils", () => ({
  formatZodError: vi.fn(),
  handleApiError: vi.fn(),
}));

const mockAuthentication = {
  type: "apiKey" as const,
  environmentPermissions: [
    {
      environmentType: "production" as const,
      workspaceId: "workspace-id",
      workspaceName: "Workspace Name",
      permission: "manage" as const,
    },
  ],
  apiKeyId: "hashed-api-key",
  organizationId: "org-id",
  organizationAccess: {},
  // The pre-workspace permission shape, still accepted at runtime.
} as unknown as TAuthenticationApiKey;

describe("apiWrapper", () => {
  test("should handle request and return response", async () => {
    const request = new Request("http://localhost", {
      headers: { "x-api-key": "valid-api-key" },
    });

    vi.mocked(authenticateRequest).mockResolvedValue(ok(mockAuthentication));
    vi.mocked(checkRateLimit).mockResolvedValue(ok({ allowed: true }));

    const handler = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    const response = await apiWrapper({
      request,
      handler,
    });

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalled();
  });

  test("opens a request scope, so code under the handler reads this request's headers", async () => {
    const request = new Request("http://localhost", {
      headers: { "x-api-key": "valid-api-key", "x-scope-probe": "from-request" },
    });

    vi.mocked(authenticateRequest).mockResolvedValue(ok(mockAuthentication));
    vi.mocked(checkRateLimit).mockResolvedValue(ok({ allowed: true }));

    // The host's ambient headers (mocked in vitestSetup) carry no such header.
    const handler = vi.fn(async () => new Response((await getRequestHeaders()).get("x-scope-probe")));
    const response = await apiWrapper({ request, handler });

    expect(await response.text()).toBe("from-request");
  });

  test("should handle errors and return error response", async () => {
    const request = new Request("http://localhost", {
      headers: { "x-api-key": "invalid-api-key" },
    });

    vi.mocked(authenticateRequest).mockResolvedValue(err({ type: "unauthorized" }));
    vi.mocked(handleApiError).mockResolvedValue(new Response("error", { status: 401 }));

    const handler = vi.fn();
    const response = await apiWrapper({
      request,
      handler,
    });

    expect(response.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  test("should parse body schema correctly", async () => {
    const request = new Request("http://localhost", {
      method: "POST",
      body: JSON.stringify({ key: "value" }),
      headers: { "Content-Type": "application/json" },
    });

    vi.mocked(authenticateRequest).mockResolvedValue(ok(mockAuthentication));

    const bodySchema = z.object({ key: z.string() });
    const handler = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));

    const response = await apiWrapper({
      request,
      schemas: { body: bodySchema },
      rateLimit: false,
      handler,
    });

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({
        parsedInput: { body: { key: "value" } },
      })
    );
  });

  test("should handle body schema errors", async () => {
    const request = new Request("http://localhost", {
      method: "POST",
      body: JSON.stringify({ key: 123 }),
      headers: { "Content-Type": "application/json" },
    });

    vi.mocked(authenticateRequest).mockResolvedValue(ok(mockAuthentication));
    vi.mocked(handleApiError).mockResolvedValue(new Response("error", { status: 400 }));

    const bodySchema = z.object({ key: z.string() });
    const handler = vi.fn();

    const response = await apiWrapper({
      request,
      schemas: { body: bodySchema },
      rateLimit: false,
      handler,
    });

    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });

  test("counts malformed JSON against the API key's rate limit and returns 400", async () => {
    const request = new Request("http://localhost", {
      method: "POST",
      body: "{ invalid json }",
      headers: { "Content-Type": "application/json" },
    });

    vi.mocked(authenticateRequest).mockResolvedValue(ok(mockAuthentication));
    vi.mocked(checkRateLimit).mockResolvedValue(ok({ allowed: true }));
    vi.mocked(handleApiError).mockResolvedValue(new Response("error", { status: 400 }));

    const bodySchema = z.object({ key: z.string() });
    const handler = vi.fn();

    const response = await apiWrapper({
      request,
      schemas: { body: bodySchema },
      handler,
    });

    expect(checkRateLimit).toHaveBeenCalledExactlyOnceWith(
      rateLimitConfigs.api.v2,
      mockAuthentication.apiKeyId
    );
    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
    expect(handleApiError).toHaveBeenCalledWith(request, {
      type: "bad_request",
      details: [
        {
          field: "error",
          issue: "Malformed JSON input, please check your request body",
        },
      ],
    });
  });

  test.each(["null", "[]", '"text"', "1"])(
    "sends a %s body to the schema without running the body transform",
    async (rawBody) => {
      const request = new Request("http://localhost", {
        method: "POST",
        body: rawBody,
        headers: { "Content-Type": "application/json" },
      });
      vi.mocked(authenticateRequest).mockResolvedValue(ok(mockAuthentication));
      vi.mocked(handleApiError).mockResolvedValue(new Response("error", { status: 422 }));
      const bodyTransform = vi.fn();
      const handler = vi.fn();

      const response = await apiWrapper({
        request,
        schemas: { body: z.object({ workspaceId: z.string() }) },
        rateLimit: false,
        bodyTransform,
        handler,
      });

      expect(response.status).toBe(422);
      expect(bodyTransform).not.toHaveBeenCalled();
      expect(handler).not.toHaveBeenCalled();
      expect(handleApiError).toHaveBeenCalledWith(
        request,
        expect.objectContaining({ type: "unprocessable_entity" })
      );
    }
  );

  test("logs a malformed body's URL with credentials in its query masked", async () => {
    const errorLog = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    const request = new Request("http://localhost/api/v2/management/webhooks?api_key=secret-value&page=2", {
      method: "POST",
      body: "{ invalid json }",
      headers: { "Content-Type": "application/json" },
    });
    vi.mocked(authenticateRequest).mockResolvedValue(ok(mockAuthentication));
    vi.mocked(handleApiError).mockResolvedValue(new Response("error", { status: 400 }));

    await apiWrapper({
      request,
      schemas: { body: z.object({ key: z.string() }) },
      rateLimit: false,
      handler: vi.fn(),
    });

    expect(errorLog).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "http://localhost/api/v2/management/webhooks?api_key=********&page=2",
      }),
      "Error parsing JSON input"
    );
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain("secret-value");
    errorLog.mockRestore();
  });

  test("should handle oversized JSON input in request body", async () => {
    const request = new Request("http://localhost", {
      method: "POST",
      body: "{}",
      headers: {
        "Content-Length": String(DEFAULT_REQUEST_BODY_LIMIT_BYTES + 1),
        "Content-Type": "application/json",
      },
    });

    vi.mocked(authenticateRequest).mockResolvedValue(ok(mockAuthentication));
    vi.mocked(handleApiError).mockResolvedValue(new Response("error", { status: 413 }));

    const bodySchema = z.object({ key: z.string() });
    const handler = vi.fn();

    const response = await apiWrapper({
      request,
      schemas: { body: bodySchema },
      rateLimit: false,
      handler,
    });

    expect(response.status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
    expect(handleApiError).toHaveBeenCalledWith(request, {
      type: "payload_too_large",
      details: [
        {
          field: "body",
          issue: `Request body must not exceed ${DEFAULT_REQUEST_BODY_LIMIT_BYTES} bytes`,
        },
      ],
    });
  });

  test("should handle empty body when body schema is provided", async () => {
    const request = new Request("http://localhost", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });

    vi.mocked(authenticateRequest).mockResolvedValue(ok(mockAuthentication));
    vi.mocked(handleApiError).mockResolvedValue(new Response("error", { status: 400 }));

    const bodySchema = z.object({ key: z.string() });
    const handler = vi.fn();

    const response = await apiWrapper({
      request,
      schemas: { body: bodySchema },
      rateLimit: false,
      handler,
    });

    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
    expect(handleApiError).toHaveBeenCalledWith(request, {
      type: "bad_request",
      details: [
        {
          field: "error",
          issue: "Malformed JSON input, please check your request body",
        },
      ],
    });
  });

  test("should parse query schema correctly", async () => {
    const request = new Request("http://localhost?key=value");

    vi.mocked(authenticateRequest).mockResolvedValue(ok(mockAuthentication));

    const querySchema = z.object({ key: z.string() });
    const handler = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));

    const response = await apiWrapper({
      request,
      schemas: { query: querySchema },
      rateLimit: false,
      handler,
    });

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({
        parsedInput: { query: { key: "value" } },
      })
    );
  });

  test("should handle query schema errors", async () => {
    const request = new Request("http://localhost?foo%ZZ=abc");

    vi.mocked(authenticateRequest).mockResolvedValue(ok(mockAuthentication));
    vi.mocked(handleApiError).mockResolvedValue(new Response("error", { status: 400 }));

    const querySchema = z.object({ key: z.string() });
    const handler = vi.fn();

    const response = await apiWrapper({
      request,
      schemas: { query: querySchema },
      rateLimit: false,
      handler,
    });

    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });

  test("should parse params schema correctly", async () => {
    const request = new Request("http://localhost");

    vi.mocked(authenticateRequest).mockResolvedValue(ok(mockAuthentication));

    const paramsSchema = z.object({ key: z.string() });
    const handler = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));

    const response = await apiWrapper({
      request,
      schemas: { params: paramsSchema },
      externalParams: Promise.resolve({ key: "value" }),
      rateLimit: false,
      handler,
    });

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({
        parsedInput: { params: { key: "value" } },
      })
    );
  });

  test("should handle no external params", async () => {
    const request = new Request("http://localhost");

    vi.mocked(authenticateRequest).mockResolvedValue(ok(mockAuthentication));
    vi.mocked(handleApiError).mockResolvedValue(new Response("error", { status: 400 }));

    const paramsSchema = z.object({ key: z.string() });
    const handler = vi.fn();

    const response = await apiWrapper({
      request,
      schemas: { params: paramsSchema },
      externalParams: undefined,
      rateLimit: false,
      handler,
    });

    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });

  test("should handle params schema errors", async () => {
    const request = new Request("http://localhost");

    vi.mocked(authenticateRequest).mockResolvedValue(ok(mockAuthentication));
    vi.mocked(handleApiError).mockResolvedValue(new Response("error", { status: 400 }));

    const paramsSchema = z.object({ key: z.string() });
    const handler = vi.fn();

    const response = await apiWrapper({
      request,
      schemas: { params: paramsSchema },
      externalParams: Promise.resolve({ notKey: "value" }),
      rateLimit: false,
      handler,
    });

    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });

  test("returns 429 before reading the body or validating missing query and path parameters", async () => {
    const request = new Request("http://localhost", {
      method: "POST",
      body: "{}",
      headers: { "x-api-key": "valid-api-key" },
    });

    vi.mocked(authenticateRequest).mockResolvedValue(ok(mockAuthentication));
    vi.mocked(checkRateLimit).mockResolvedValue(ok({ allowed: false }));
    vi.mocked(handleApiError).mockReturnValue(new Response("rate limit exceeded", { status: 429 }));

    const handler = vi.fn();
    const response = await apiWrapper({
      request,
      schemas: {
        body: z.object({}),
        query: z.object({ key: z.string() }),
        params: z.object({ id: z.string() }),
      },
      handler,
    });

    expect(handleApiError).toHaveBeenCalledWith(
      request,
      expect.objectContaining({ type: "too_many_requests" })
    );
    expect(response.status).toBe(429);
    expect(request.bodyUsed).toBe(false);
    expect(handler).not.toHaveBeenCalled();
  });

  test("should handle rate limit check failure gracefully", async () => {
    const request = new Request("http://localhost", {
      headers: { "x-api-key": "valid-api-key" },
    });

    vi.mocked(authenticateRequest).mockResolvedValue(ok(mockAuthentication));
    // When rate limiting fails (e.g., Redis connection issues), checkRateLimit fails open by returning allowed: true
    vi.mocked(checkRateLimit).mockResolvedValue(ok({ allowed: true }));

    const handler = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    const response = await apiWrapper({
      request,
      handler,
    });

    // Should fail open for availability
    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalled();
  });

  test("forwards allowOrganizationOnlyApiKey=true to authenticateRequest", async () => {
    const request = new Request("http://localhost", {
      headers: { "x-api-key": "valid-api-key" },
    });

    vi.mocked(authenticateRequest).mockClear();
    vi.mocked(authenticateRequest).mockResolvedValue(ok(mockAuthentication));

    const handler = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    await apiWrapper({ request, handler, rateLimit: false, allowOrganizationOnlyApiKey: true });

    expect(authenticateRequest).toHaveBeenCalledWith(request, { allowOrganizationOnlyApiKey: true });
  });

  test("defaults allowOrganizationOnlyApiKey to false when omitted", async () => {
    const request = new Request("http://localhost", {
      headers: { "x-api-key": "valid-api-key" },
    });

    vi.mocked(authenticateRequest).mockClear();
    vi.mocked(authenticateRequest).mockResolvedValue(ok(mockAuthentication));

    const handler = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    await apiWrapper({ request, handler, rateLimit: false });

    expect(authenticateRequest).toHaveBeenCalledWith(request, { allowOrganizationOnlyApiKey: false });
  });
});
