import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  apiKeyAuth,
  applyIPRateLimit,
  applyRateLimit,
  authenticateApiKeyFromHeaders,
  createRequest,
  handleAuthenticatedMcpRequest,
} from "./auth-test-fixtures";

describe("handleAuthenticatedMcpRequest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(applyRateLimit).mockResolvedValue({ allowed: true });
    vi.mocked(applyIPRateLimit).mockResolvedValue({ allowed: true });
  });

  test("attaches MCP auth info and request headers to handler response", async () => {
    vi.mocked(authenticateApiKeyFromHeaders).mockResolvedValue(apiKeyAuth);
    const handler = vi.fn((request: Request & { auth?: unknown }) => {
      expect(request.auth).toMatchObject({
        clientId: "key_1",
      });
      return Promise.resolve(Response.json({ ok: true }));
    });

    const response = await handleAuthenticatedMcpRequest(
      createRequest("http://localhost/api/mcp", {
        "x-request-id": "req_2",
        "x-api-key": "fbk_test",
      }),
      handler
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("X-Request-Id")).toBe("req_2");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: true });
  });
});
