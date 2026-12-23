import { assert, beforeEach, describe, expect, test, vi } from "vitest";
import { ApiKeyPermission } from "@formbricks/database/prisma";
import { TooManyRequestsError } from "@formbricks/types/errors";
import {
  GRANT_ROWS,
  MCP_AUDIENCE,
  MCP_CHALLENGE_SCOPE,
  TOKEN_IAT,
  apiKeyAuth,
  applyIPRateLimit,
  applyRateLimit,
  authenticateApiKeyFromHeaders,
  authenticateMcpRequest,
  createRequest,
  getMcpAuthentication,
  getMcpRequestId,
  userFindUniqueMock,
  verifyBearerTokenMock,
} from "./auth-test-fixtures";

describe("authenticateMcpRequest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifyBearerTokenMock.mockReset();
    userFindUniqueMock.mockResolvedValue({
      isActive: true,
      memberships: [{ role: "member" }],
      mcpGrants: GRANT_ROWS,
    });
    vi.mocked(applyRateLimit).mockResolvedValue({ allowed: true });
    vi.mocked(applyIPRateLimit).mockResolvedValue({ allowed: true });
  });

  test("returns 401 when no API key authenticates", async () => {
    vi.mocked(authenticateApiKeyFromHeaders).mockResolvedValue(null);

    const result = await authenticateMcpRequest(createRequest());

    assert.isFalse(result.ok);
    expect(result.response.status).toBe(401);
    // The challenge must advertise every resource scope so clients request them at consent and can
    // reach the write tools (advertising only read is why write was unreachable — ENG-1055 QA),
    // plus offline_access so a client that registers from this string can still be granted a
    // refresh token (ENG-2175). Asserted against the real constant, not a literal.
    expect(result.response.headers.get("WWW-Authenticate")).toContain(`scope="${MCP_CHALLENGE_SCOPE}"`);
    expect(MCP_CHALLENGE_SCOPE).toContain("offline_access");
    // Exactly one challenge, this one. `problemUnauthorized` contributes none of its own — the plain
    // bearer challenge is attached by the v3 wrapper only for auth modes that accept a bearer API key
    // — so this pins that MCP's richer challenge stands alone. Were a second ever to join it, a client
    // reading two comma-joined challenges would discover no `resource_metadata`.
    expect(result.response.headers.get("WWW-Authenticate")).not.toContain('realm="formbricks"');
    expect(await result.response.json()).toMatchObject({
      code: "not_authenticated",
      detail: "API key or OAuth access token required",
    });
  });

  test("returns 429 when missing credentials exceed the unauthenticated MCP rate limit", async () => {
    vi.mocked(applyIPRateLimit).mockRejectedValue(new TooManyRequestsError("Too many auth requests", 45));

    const result = await authenticateMcpRequest(createRequest());

    assert.isFalse(result.ok);
    expect(result.response.status).toBe(429);
    expect(result.response.headers.get("Retry-After")).toBe("45");
    expect(applyRateLimit).not.toHaveBeenCalled();
  });

  test("rejects API keys in query parameters", async () => {
    const result = await authenticateMcpRequest(createRequest("http://localhost/api/mcp?apiKey=secret"));

    assert.isFalse(result.ok);
    expect(authenticateApiKeyFromHeaders).not.toHaveBeenCalled();
    expect(result.response.status).toBe(400);
    const body = await result.response.json();
    expect(body.invalid_params[0].name).toBe("query");
  });

  test("rejects query credential parameters case-insensitively", async () => {
    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp?Authorization=Bearer%20secret")
    );

    assert.isFalse(result.ok);
    expect(authenticateApiKeyFromHeaders).not.toHaveBeenCalled();
    expect(result.response.status).toBe(400);
  });

  test("rejects cross-origin browser requests", async () => {
    const result = await authenticateMcpRequest(
      createRequest("https://app.example.com/api/mcp", {
        origin: "https://evil.example.com",
        host: "app.example.com",
      })
    );

    assert.isFalse(result.ok);
    expect(authenticateApiKeyFromHeaders).not.toHaveBeenCalled();
    expect(result.response.status).toBe(403);
  });

  test("does not trust forwarded host headers for origin validation", async () => {
    const result = await authenticateMcpRequest(
      createRequest("https://app.example.com/api/mcp", {
        origin: "https://evil.example.com",
        "x-forwarded-host": "evil.example.com",
        "x-forwarded-proto": "https",
      })
    );

    assert.isFalse(result.ok);
    expect(authenticateApiKeyFromHeaders).not.toHaveBeenCalled();
    expect(result.response.status).toBe(403);
  });

  test("allows the configured public origin", async () => {
    vi.mocked(authenticateApiKeyFromHeaders).mockResolvedValue(apiKeyAuth);

    const result = await authenticateMcpRequest(
      createRequest("http://internal.local/api/mcp", {
        origin: "https://app.example.com",
        "x-api-key": "fbk_test",
      })
    );

    expect(result.ok).toBe(true);
  });

  test("returns auth info for a valid API key and rate limits by API key id", async () => {
    vi.mocked(authenticateApiKeyFromHeaders).mockResolvedValue(apiKeyAuth);

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", {
        "x-request-id": "req_1",
        "x-api-key": "fbk_test",
      })
    );

    assert.isTrue(result.ok);
    expect(result.requestId).toBe("req_1");
    expect(result.authInfo.clientId).toBe("key_1");
    expect(result.authInfo.token).toBe("key_1");
    expect(getMcpAuthentication(result.authInfo)).toEqual(apiKeyAuth);
    expect(getMcpRequestId(result.authInfo)).toBe("req_1");
    // A write-capable key must reach every tool group's read AND write tools. Asserted exactly
    // rather than with `arrayContaining`, which is a subset matcher: it passed whether or not
    // `getMcpScopes` granted `responses:write`, so deleting that line left the whole suite green.
    // The read-only case below has always been exact; this one now matches it.
    // Sorted on both sides: the set is the contract, the order is an artefact of the `Set` insertion
    // in `getMcpScopes`. Consumers read these through `hasMcpScopes`, so reordering the adds would
    // break this test without breaking anything real.
    expect([...result.authInfo.scopes].sort()).toEqual(
      [
        "surveys:read",
        "workflows:read",
        "feedbackRecords:read",
        "responses:read",
        "dashboards:read",
        "audience:read",
        "organization:read",
        "surveys:write",
        "workflows:write",
        "feedbackRecords:write",
        "responses:write",
        "dashboards:write",
        "audience:write",
        "organization:write",
      ].sort()
    );
    expect(applyRateLimit).toHaveBeenCalledWith(expect.objectContaining({ namespace: "api:v3" }), "key_1");
  });

  test("grants only read scopes to a read-only API key", async () => {
    vi.mocked(authenticateApiKeyFromHeaders).mockResolvedValue({
      ...apiKeyAuth,
      organizationAccess: { accessControl: { read: true, write: false } },
      workspacePermissions: [
        { workspaceId: "workspace_1", workspaceName: "Workspace", permission: ApiKeyPermission.read },
      ],
    });

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", { "x-api-key": "fbk_test" })
    );

    assert.isTrue(result.ok);
    // `responses:read` (ENG-2862) and `dashboards:read` (ENG-6581) ride along: the operations behind
    // them still check the key's workspace permission, exactly as the same key's REST calls do.
    expect([...result.authInfo.scopes].sort()).toEqual(
      [
        "surveys:read",
        "workflows:read",
        "feedbackRecords:read",
        "responses:read",
        "dashboards:read",
        "audience:read",
        "organization:read",
      ].sort()
    );
  });

  test("a malformed stored write flag cannot grant organization write scope", async () => {
    const accessControl = { read: true, write: false };
    // The JSON column is read without parsing it.
    Object.assign(accessControl, { write: "false" });
    vi.mocked(authenticateApiKeyFromHeaders).mockResolvedValue({
      ...apiKeyAuth,
      organizationAccess: { accessControl },
      workspacePermissions: [],
    });

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", { "x-api-key": "fbk_test" })
    );

    assert.isTrue(result.ok);
    expect(result.authInfo.scopes).toContain("organization:read");
    expect(result.authInfo.scopes).not.toContain("organization:write");
  });

  test("keeps a workspace read-only when Access Control grants organization write", async () => {
    vi.mocked(authenticateApiKeyFromHeaders).mockResolvedValue({
      ...apiKeyAuth,
      workspacePermissions: [
        { workspaceId: "workspace_1", workspaceName: "Workspace", permission: ApiKeyPermission.read },
      ],
    });

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", { "x-api-key": "fbk_test" })
    );

    assert.isTrue(result.ok);
    expect(result.authInfo.scopes).toContain("surveys:read");
    expect(result.authInfo.scopes.filter((scope) => scope.endsWith(":write"))).toEqual([
      "organization:write",
    ]);
  });

  test.each(["accessControl", "contactDirectories"] as const)(
    "limits a key with only %s write to organization write scopes",
    async (capability) => {
      vi.mocked(authenticateApiKeyFromHeaders).mockResolvedValue({
        ...apiKeyAuth,
        organizationAccess: {
          accessControl: { read: false, write: false },
          contactDirectories: { read: false, write: false },
          [capability]: { read: true, write: true },
        },
        workspacePermissions: [],
      });

      const result = await authenticateMcpRequest(
        createRequest("http://localhost/api/mcp", { "x-api-key": "fbk_test" })
      );

      assert.isTrue(result.ok);
      expect(result.authInfo.scopes).toContain("organization:read");
      expect(result.authInfo.scopes.filter((scope) => scope.endsWith(":write"))).toEqual([
        "organization:write",
      ]);
      // Organization-only keys must opt in without bypassing revoked workspace grants.
      expect(authenticateApiKeyFromHeaders).toHaveBeenCalledWith(expect.anything(), {
        allowKnowledgeGraphOnlyApiKey: true,
        allowOrganizationOnlyApiKey: true,
        requireNoWorkspaceGrants: true,
      });
    }
  );

  test("returns 429 when rate limited", async () => {
    vi.mocked(authenticateApiKeyFromHeaders).mockResolvedValue(apiKeyAuth);
    vi.mocked(applyRateLimit).mockRejectedValue(new TooManyRequestsError("Too many requests", 30));

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", {
        "x-api-key": "fbk_test",
      })
    );

    assert.isFalse(result.ok);
    expect(result.response.status).toBe(429);
    expect(result.response.headers.get("Retry-After")).toBe("30");
  });

  test("bounds a Dashboard viewer's OAuth token to dashboards:read, whatever it carries (ADR-0025)", async () => {
    userFindUniqueMock.mockResolvedValueOnce({
      isActive: true,
      memberships: [{ role: "dashboard_viewer" }, { role: "dashboard_viewer" }],
      mcpGrants: GRANT_ROWS,
    });
    verifyBearerTokenMock.mockResolvedValue({
      iat: TOKEN_IAT,
      aud: MCP_AUDIENCE,
      sub: "viewer_1",
      exp: 2_000_000_000,
      azp: "client_1",
      scope:
        "openid offline_access surveys:read responses:read feedbackRecords:read dashboards:read dashboards:write",
    });

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", { authorization: "Bearer oauth_access_token" })
    );

    assert.isTrue(result.ok);
    expect(result.authInfo.scopes).toEqual(["openid", "offline_access", "dashboards:read"]);
    // get_chart_data reads this to let the trimmed token read a chart through its dashboard.
    expect(result.authInfo.extra.dashboardViewerOnly).toBe(true);
    expect(userFindUniqueMock).toHaveBeenCalledTimes(1);
  });

  test("keeps the scopes of a viewer who holds another role in some organization", async () => {
    userFindUniqueMock.mockResolvedValueOnce({
      isActive: true,
      memberships: [{ role: "dashboard_viewer" }, { role: "member" }],
      mcpGrants: GRANT_ROWS,
    });
    verifyBearerTokenMock.mockResolvedValue({
      iat: TOKEN_IAT,
      aud: MCP_AUDIENCE,
      sub: "mixed_1",
      exp: 2_000_000_000,
      azp: "client_1",
      scope: "openid surveys:read dashboards:read",
    });

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", { authorization: "Bearer oauth_access_token" })
    );

    assert.isTrue(result.ok);
    expect(result.authInfo.scopes).toEqual(["openid", "surveys:read", "dashboards:read"]);
    expect(result.authInfo.extra.dashboardViewerOnly).toBeUndefined();
  });

  test("refuses a Dashboard viewer's token that carries no dashboards:read", async () => {
    userFindUniqueMock.mockResolvedValueOnce({
      isActive: true,
      memberships: [{ role: "dashboard_viewer" }],
      mcpGrants: GRANT_ROWS,
    });
    verifyBearerTokenMock.mockResolvedValue({
      iat: TOKEN_IAT,
      aud: MCP_AUDIENCE,
      sub: "viewer_1",
      exp: 2_000_000_000,
      azp: "client_1",
      scope: "openid surveys:read responses:read",
    });

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", { authorization: "Bearer oauth_access_token" })
    );

    assert.isFalse(result.ok);
    expect(result.response.status).toBe(403);
  });
});
