import { beforeEach, describe, expect, test, vi } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";
import {
  CHALLENGE_GRAMMAR,
  GRANT_ROWS,
  MCP_AUDIENCE,
  TOKEN_IAT,
  applyIPRateLimit,
  applyRateLimit,
  authenticateMcpRequest,
  createRequest,
  userFindUniqueMock,
  verifyBearerTokenMock,
  warnMock,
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

  test("rejects OAuth bearer tokens holding no MCP resource scope at all", async () => {
    verifyBearerTokenMock.mockResolvedValue({
      iat: TOKEN_IAT,
      aud: MCP_AUDIENCE,
      sub: "user_1",
      client_id: "client_2",
      scope: "openid profile email",
    });

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", {
        authorization: "Bearer oauth_access_token",
      })
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(403);
      expect(result.response.headers.get("WWW-Authenticate")).toContain('error="insufficient_scope"');
      // Deliberately the RESOURCE scopes, not the challenge scope: RFC 6750 `scope` names what the
      // resource requires, and offline_access is not one of those. If this ever needs offline_access
      // added, the baseline auth gate has been widened and MCP is accepting a token that grants no
      // resource access.
      expect(result.response.headers.get("WWW-Authenticate")).toContain(
        'scope="surveys:read surveys:write workflows:read workflows:write feedbackRecords:read feedbackRecords:write responses:read responses:write dashboards:read dashboards:write knowledgeGraphs:read knowledgeGraphs:write audience:read audience:write organization:read organization:write"'
      );
    }
    expect(applyRateLimit).not.toHaveBeenCalled();
  });

  // The inverse of the challenge fix: offline_access is advertised so clients can obtain a refresh
  // token, but it grants no resource access, so it must never satisfy the baseline gate on its own.
  test("rejects an OAuth bearer token scoped only to offline_access", async () => {
    verifyBearerTokenMock.mockResolvedValue({
      iat: TOKEN_IAT,
      aud: MCP_AUDIENCE,
      sub: "user_1",
      client_id: "client_2",
      scope: "openid profile email offline_access",
    });

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", {
        authorization: "Bearer oauth_access_token",
      })
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(403);
      expect(result.response.headers.get("WWW-Authenticate")).toContain('error="insufficient_scope"');
    }
  });

  // Any single resource scope is enough to authenticate: a feedbackRecords-only grant is a legitimate
  // MCP client and must not be turned away for lacking surveys:read (per-tool guards still apply).
  // `responses:read` joined that list with ENG-3470; before it, a responses-only token was refused here.
  test.each([["feedbackRecords:read"], ["surveys:write"], ["responses:read"]])(
    "authenticates an OAuth token scoped only to %s",
    async (scope) => {
      verifyBearerTokenMock.mockResolvedValue({
        iat: TOKEN_IAT,
        aud: MCP_AUDIENCE,
        sub: "user_1",
        azp: "client_1",
        scope,
      });

      const result = await authenticateMcpRequest(
        createRequest("http://localhost/api/mcp", {
          authorization: "Bearer oauth_access_token",
        })
      );

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.authInfo.scopes).toEqual([scope]);
      }
    }
  );

  // Verification is stubbed here, so these two exercise the resource server's audience check on its
  // own — with no jose `aud` enforcement upstream of it. That is not a contrived setup: the 1.7
  // provider drops `verifyOptions.audience` from its own verification, at which point this check is
  // the only thing standing between a foreign-audience token and the MCP tools.
  test("rejects an OAuth token whose audience omits the MCP resource, independently of jose", async () => {
    verifyBearerTokenMock.mockResolvedValue({
      iat: TOKEN_IAT,
      aud: "https://other.example.com/api",
      sub: "user_1",
      azp: "client_1",
      scope: "surveys:read",
    });

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", {
        authorization: "Bearer oauth_access_token",
      })
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(401);
      expect(await result.response.json()).toMatchObject({ detail: "Invalid OAuth access token" });
    }
    expect(applyRateLimit).not.toHaveBeenCalled();
  });

  test("returns 429 when audience-rejected tokens exceed the unauthenticated MCP rate limit", async () => {
    verifyBearerTokenMock.mockResolvedValue({
      iat: TOKEN_IAT,
      aud: [MCP_AUDIENCE, "https://other.example.com/api"],
      sub: "user_1",
      azp: "client_1",
      scope: "surveys:read",
    });
    vi.mocked(applyIPRateLimit).mockRejectedValue(new TooManyRequestsError("Too many auth requests", 45));

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", {
        authorization: "Bearer oauth_access_token",
      })
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(429);
      expect(result.response.headers.get("Retry-After")).toBe("45");
    }
  });

  test("rejects OAuth bearer tokens without a user subject", async () => {
    verifyBearerTokenMock.mockResolvedValue({
      iat: TOKEN_IAT,
      aud: MCP_AUDIENCE,
      azp: "client_1",
      scope: "surveys:read",
    });

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", {
        authorization: "Bearer oauth_access_token",
      })
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(401);
      expect(await result.response.json()).toMatchObject({
        detail: "User OAuth access token required",
      });
    }
    expect(applyIPRateLimit).toHaveBeenCalledWith(expect.objectContaining({ namespace: "api:mcp:auth" }));
  });

  test("rejects invalid OAuth bearer tokens with an OAuth challenge", async () => {
    const invalidTokenError = Object.assign(new Error("Invalid token"), {
      code: "ERR_JWS_SIGNATURE_VERIFICATION_FAILED",
    });
    verifyBearerTokenMock.mockRejectedValue(invalidTokenError);

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", {
        authorization: "Bearer oauth_access_token",
      })
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(401);
      // Auth-params are comma-separated (RFC 9110 `#auth-param`), so a strict client parser can read
      // `resource_metadata` out of the challenge instead of choking on the whole tail. What this case is
      // really about is the metadata URL being built from the configured origin, so assert that plus the
      // grammar — not the scope list, which is pinned from the real constant elsewhere.
      const challenge = result.response.headers.get("WWW-Authenticate");
      expect(challenge).toMatch(CHALLENGE_GRAMMAR);
      expect(challenge).toContain(
        'resource_metadata="https://app.example.com/.well-known/oauth-protected-resource/api/mcp"'
      );
      expect(await result.response.json()).toMatchObject({
        detail: "Invalid OAuth access token",
      });
    }
    expect(applyIPRateLimit).toHaveBeenCalledWith(expect.objectContaining({ namespace: "api:mcp:auth" }));
    expect(warnMock).toHaveBeenCalledWith(
      {
        errorCode: "ERR_JWS_SIGNATURE_VERIFICATION_FAILED",
        errorName: "Error",
        failureSource: "token_verification",
        statusCode: 401,
      },
      "MCP OAuth authentication failed"
    );
  });

  test("returns 429 when OAuth requests are rate limited", async () => {
    verifyBearerTokenMock.mockResolvedValue({
      iat: TOKEN_IAT,
      aud: MCP_AUDIENCE,
      sub: "user_1",
      azp: "client_1",
      scope: "surveys:read",
    });
    vi.mocked(applyRateLimit).mockRejectedValue(new TooManyRequestsError("Too many requests", 30));

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", {
        authorization: "Bearer oauth_access_token",
      })
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(429);
      expect(result.response.headers.get("Retry-After")).toBe("30");
    }
    expect(applyRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ namespace: "api:v3" }),
      "oauth:user_1"
    );
  });
});
