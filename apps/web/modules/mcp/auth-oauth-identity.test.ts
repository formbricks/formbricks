import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  CHALLENGE_GRAMMAR,
  GRANT_CREATED_AT,
  GRANT_ROWS,
  MCP_AUDIENCE,
  TOKEN_IAT,
  applyIPRateLimit,
  applyRateLimit,
  authenticateApiKeyFromHeaders,
  authenticateMcpRequest,
  createRequest,
  getMcpAuthentication,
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

  test("authenticates OAuth bearer tokens and rate limits by user and client", async () => {
    verifyBearerTokenMock.mockResolvedValue({
      iat: TOKEN_IAT,
      aud: MCP_AUDIENCE,
      sub: "user_1",
      email: "user@example.com",
      name: "Test User",
      exp: 2_000_000_000,
      azp: "client_1",
      scope: "openid profile email surveys:read surveys:write",
    });

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", {
        authorization: "Bearer oauth_access_token",
        "x-request-id": "req_oauth",
      })
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.authInfo.clientId).toBe("client_1");
      expect(result.authInfo.scopes).toEqual(["openid", "profile", "email", "surveys:read", "surveys:write"]);
      expect(result.authInfo.extra.authMethod).toBe("oauth");
      expect(getMcpAuthentication(result.authInfo)).toMatchObject({
        user: {
          id: "user_1",
          email: "user@example.com",
          name: "Test User",
        },
      });
    }
    expect(authenticateApiKeyFromHeaders).not.toHaveBeenCalled();
    // Exact equality on purpose: this is the canary for the verify options drifting. `typ` pins the
    // RFC 9068 access-token type, enforceable from Better Auth 1.7 (1.6 emitted no typ header).
    expect(verifyBearerTokenMock).toHaveBeenCalledWith("oauth_access_token", {
      verifyOptions: {
        audience: "https://app.example.com/api/mcp",
        issuer: "https://app.example.com/api/auth",
        typ: "at+jwt",
      },
      jwksUrl: "http://formbricks:3000/api/auth/jwks",
    });
    // One read answers whether the user is active, whether they are only a Dashboard viewer, and the
    // connection's grant.
    expect(userFindUniqueMock).toHaveBeenCalledTimes(1);
    expect(userFindUniqueMock).toHaveBeenCalledWith({
      where: { id: "user_1" },
      select: {
        isActive: true,
        memberships: { select: { role: true } },
        mcpGrants: {
          where: { clientId: "client_1" },
          select: { id: true, access: true, permissions: true, createdAt: true },
        },
      },
    });
    expect(applyRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ namespace: "api:v3" }),
      "oauth:user_1"
    );
  });

  // ENG-7314: tokens no longer carry email/name unless those scopes were approved.
  test("authenticates a token that carries no identity claims", async () => {
    verifyBearerTokenMock.mockResolvedValue({
      iat: TOKEN_IAT,
      aud: MCP_AUDIENCE,
      sub: "user_1",
      exp: 2_000_000_000,
      azp: "client_1",
      scope: "surveys:read",
    });

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", { authorization: "Bearer oauth_access_token" })
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(getMcpAuthentication(result.authInfo)).toMatchObject({
        user: { id: "user_1", email: null, name: null },
      });
    }
  });

  // ENG-7314: registration is free, so a per-client bucket multiplied the budget by the client count.
  test("charges one rate-limit bucket per user, whichever client the token belongs to", async () => {
    for (const azp of ["client_a", "client_b"]) {
      verifyBearerTokenMock.mockResolvedValue({
        iat: TOKEN_IAT,
        aud: MCP_AUDIENCE,
        sub: "user_1",
        exp: 2_000_000_000,
        azp,
        scope: "surveys:read",
      });
      await authenticateMcpRequest(
        createRequest("http://localhost/api/mcp", { authorization: "Bearer oauth_access_token" })
      );
    }

    const keys = vi.mocked(applyRateLimit).mock.calls.map(([, key]) => key);
    expect(keys.slice(-2)).toEqual(["oauth:user_1", "oauth:user_1"]);
  });

  test("rejects OAuth bearer tokens for inactive users", async () => {
    verifyBearerTokenMock.mockResolvedValue({
      iat: TOKEN_IAT,
      aud: MCP_AUDIENCE,
      sub: "user_1",
      azp: "client_1",
      scope: "surveys:read surveys:write",
    });
    userFindUniqueMock.mockResolvedValue({ isActive: false, memberships: [], mcpGrants: GRANT_ROWS });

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
    // One read answers whether the user is active, whether they are only a Dashboard viewer, and the
    // connection's grant.
    expect(userFindUniqueMock).toHaveBeenCalledTimes(1);
    expect(userFindUniqueMock).toHaveBeenCalledWith({
      where: { id: "user_1" },
      select: {
        isActive: true,
        memberships: { select: { role: true } },
        mcpGrants: {
          where: { clientId: "client_1" },
          select: { id: true, access: true, permissions: true, createdAt: true },
        },
      },
    });
    expect(applyIPRateLimit).toHaveBeenCalledWith(expect.objectContaining({ namespace: "api:mcp:auth" }));
    expect(applyRateLimit).not.toHaveBeenCalled();
  });

  test.each([["has no grant (revoked, or never written)", []]])(
    "rejects an OAuth bearer token whose connection %s",
    async (_case, mcpGrants) => {
      verifyBearerTokenMock.mockResolvedValue({
        iat: TOKEN_IAT,
        aud: MCP_AUDIENCE,
        sub: "user_1",
        azp: "client_1",
        scope: "surveys:read surveys:write",
      });
      userFindUniqueMock.mockResolvedValue({ isActive: true, memberships: [{ role: "member" }], mcpGrants });

      const result = await authenticateMcpRequest(
        createRequest("http://localhost/api/mcp", { authorization: "Bearer oauth_access_token" })
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.response.status).toBe(401);
        expect(await result.response.json()).toMatchObject({ detail: "Invalid OAuth access token" });
      }
      expect(applyRateLimit).not.toHaveBeenCalled();
    }
  );

  // Revoke and a new approval of the same client make a new grant under the same user and client.
  test.each([
    ["issued before its grant was created", { iat: TOKEN_IAT - 120 }],
    ["without an issue time", { iat: undefined }],
  ])("rejects an OAuth bearer token %s", async (_case, claims) => {
    verifyBearerTokenMock.mockResolvedValue({
      aud: MCP_AUDIENCE,
      sub: "user_1",
      azp: "client_1",
      scope: "surveys:read surveys:write",
      ...claims,
    });
    userFindUniqueMock.mockResolvedValue({
      isActive: true,
      memberships: [{ role: "member" }],
      mcpGrants: GRANT_ROWS,
    });

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", { authorization: "Bearer oauth_access_token" })
    );

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(401);
  });

  // Every token from this release names the grant it was issued under, and that is the check: issue times
  // can't tell an old token from a new grant made in the same second, or on a pod with another clock.
  test.each([
    ["names the connection's grant, even when issued long before it", "grant_1", TOKEN_IAT - 3_600, true],
    ["names another grant, even when issued after this one", "grant_old", TOKEN_IAT + 3_600, false],
    // Minted while the connection had no grant: no grant made later takes it in, issue time regardless.
    ["names no grant, even when issued after this one", null, TOKEN_IAT + 3_600, false],
  ])("an OAuth bearer token that %s", async (_case, claimedGrant, iat, accepted) => {
    verifyBearerTokenMock.mockResolvedValue({
      iat,
      mcp_grant: claimedGrant,
      aud: MCP_AUDIENCE,
      sub: "user_1",
      azp: "client_1",
      scope: "surveys:read surveys:write",
    });
    userFindUniqueMock.mockResolvedValue({
      isActive: true,
      memberships: [{ role: "member" }],
      mcpGrants: [{ ...GRANT_ROWS[0], id: "grant_1" }],
    });

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", { authorization: "Bearer oauth_access_token" })
    );

    expect(result.ok).toBe(accepted);
  });

  // A token without the claim was issued by the release before it: its issue time is checked instead.
  test("accepts an OAuth bearer token issued in the second its grant was created", async () => {
    verifyBearerTokenMock.mockResolvedValue({
      iat: Math.floor(GRANT_CREATED_AT.getTime() / 1000),
      aud: MCP_AUDIENCE,
      sub: "user_1",
      azp: "client_1",
      scope: "surveys:read surveys:write",
    });
    userFindUniqueMock.mockResolvedValue({
      isActive: true,
      memberships: [{ role: "member" }],
      mcpGrants: [{ ...GRANT_ROWS[0], createdAt: new Date(GRANT_CREATED_AT.getTime() + 999) }],
    });

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", { authorization: "Bearer oauth_access_token" })
    );

    expect(result.ok).toBe(true);
  });

  test("attaches the connection's grant, read with the user, to an OAuth request", async () => {
    verifyBearerTokenMock.mockResolvedValue({
      iat: TOKEN_IAT,
      aud: MCP_AUDIENCE,
      sub: "user_1",
      azp: "client_1",
      scope: "surveys:read surveys:write",
    });
    userFindUniqueMock.mockResolvedValue({
      isActive: true,
      memberships: [{ role: "member" }],
      // A level the permission does not offer, and an unknown permission, read as No access.
      mcpGrants: [
        {
          id: "grant_1",
          access: "all",
          permissions: { surveys: "read", workflowRuns: "write", everything: "write" },
          createdAt: GRANT_CREATED_AT,
        },
      ],
    });

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", { authorization: "Bearer oauth_access_token" })
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.authInfo.extra.grant).toEqual({
        id: "grant_1",
        access: "all",
        permissions: { surveys: "read" },
      });
    }
    expect(userFindUniqueMock).toHaveBeenCalledTimes(1);
  });

  // ENG-7153: organization & workspace access is enforced by `can()`, so such a grant authenticates.
  test("accepts a connection whose grant selects workspaces, carrying the grant for can()", async () => {
    verifyBearerTokenMock.mockResolvedValue({
      iat: TOKEN_IAT,
      aud: MCP_AUDIENCE,
      sub: "user_1",
      azp: "client_1",
      scope: "surveys:read surveys:write",
    });
    userFindUniqueMock.mockResolvedValue({
      isActive: true,
      memberships: [{ role: "member" }],
      mcpGrants: [
        {
          id: "grant_1",
          access: "workspaces",
          permissions: { surveys: "write" },
          createdAt: GRANT_CREATED_AT,
        },
      ],
    });

    const result = await authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", { authorization: "Bearer oauth_access_token" })
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.authInfo.extra.grant).toEqual({
        id: "grant_1",
        access: "workspaces",
        permissions: { surveys: "write" },
      });
    }
  });
});
