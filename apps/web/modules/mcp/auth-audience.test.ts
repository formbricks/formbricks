import { SignJWT, generateKeyPair, jwtVerify } from "jose";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  GRANT_ROWS,
  MCP_AUDIENCE,
  USERINFO_AUDIENCE,
  applyIPRateLimit,
  applyRateLimit,
  authenticateMcpRequest,
  createRequest,
  getJwksMock,
  userFindUniqueMock,
  verifyBearerTokenMock,
} from "./auth-test-fixtures";

// GHSA-p2fr-6hmx-4528. Everywhere else in this file `verifyBearerToken` is stubbed with a payload,
// which cannot show whether a token is really accepted — the audience rule lives in jose's semantics,
// not in a fixture. Here the stub does what the real resource client does (hand the token to jose with
// the production `verifyOptions`), and the tokens are genuinely signed, so these cases exercise the
// actual verification path.
describe("MCP OAuth access token audience binding", () => {
  const ISSUER = "https://app.example.com/api/auth";
  let keyPair: Awaited<ReturnType<typeof generateKeyPair>>;

  beforeEach(async () => {
    vi.clearAllMocks();
    userFindUniqueMock.mockResolvedValue({
      isActive: true,
      memberships: [{ role: "member" }],
      mcpGrants: GRANT_ROWS,
    });
    vi.mocked(applyRateLimit).mockResolvedValue({ allowed: true });
    vi.mocked(applyIPRateLimit).mockResolvedValue({ allowed: true });

    keyPair = await generateKeyPair("ES256");
    // A served key set: these cases are about the token, not about loading the keys.
    getJwksMock.mockResolvedValue({ keys: [] });
    verifyBearerTokenMock.mockImplementation(
      async (token: string, opts: { verifyOptions: { audience: string; issuer: string } }) =>
        (await jwtVerify(token, keyPair.publicKey, opts.verifyOptions)).payload
    );
  });

  async function signAccessToken(aud: string | string[] | undefined): Promise<string> {
    const token = new SignJWT({ scope: "surveys:read", azp: "client_1" })
      // `typ: at+jwt` is what Better Auth 1.7 stamps on an access token (RFC 9068 §2.1), and the
      // resource server now requires it — so the fixtures have to carry it to stay realistic.
      .setProtectedHeader({ alg: "ES256", typ: "at+jwt" })
      .setIssuer(ISSUER)
      .setSubject("user_1")
      .setIssuedAt()
      .setExpirationTime("15m");

    if (aud !== undefined) {
      token.setAudience(aud);
    }

    return token.sign(keyPair.privateKey);
  }

  async function authenticateWithAudience(aud: string | string[] | undefined) {
    return authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", {
        authorization: `Bearer ${await signAccessToken(aud)}`,
      })
    );
  }

  test("accepts a token minted for the MCP resource", async () => {
    const result = await authenticateWithAudience(MCP_AUDIENCE);

    expect(result.ok).toBe(true);
  });

  test("accepts a single-element audience array", async () => {
    const result = await authenticateWithAudience([MCP_AUDIENCE]);

    expect(result.ok).toBe(true);
  });

  // Not a hypothetical, and not a future shape either: the provider already appends its own UserInfo
  // endpoint to `aud` whenever `openid` is in the granted scopes (`checkResource` does it today, and
  // the 1.7 resource model keeps the behaviour). `openid` leads MCP_OAUTH_SCOPES and every
  // DCR-registered client gets it, so a rule of "exactly one audience" would reject ordinary tokens
  // right now — which is why the check is an allow-list.
  test("accepts the MCP resource alongside the authorization server's UserInfo endpoint", async () => {
    const result = await authenticateWithAudience([MCP_AUDIENCE, USERINFO_AUDIENCE]);

    expect(result.ok).toBe(true);
  });

  test("rejects a token that also names a foreign resource server", async () => {
    const foreignAudience = [MCP_AUDIENCE, "https://other.example.com/api"];

    // The vulnerability, made explicit: handed the exact options production passes, jose accepts this
    // token, because its `aud` check asks whether our identifier is *present*, not whether it is the
    // only one. Nothing in the library layer stands between this token and the MCP tools.
    await expect(
      jwtVerify(await signAccessToken(foreignAudience), keyPair.publicKey, {
        audience: MCP_AUDIENCE,
        issuer: ISSUER,
      })
    ).resolves.toBeDefined();

    const result = await authenticateWithAudience(foreignAudience);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(401);
      // Same opaque refusal as any other bad token — the caller learns nothing about why.
      expect(await result.response.json()).toMatchObject({ detail: "Invalid OAuth access token" });
    }
    expect(applyIPRateLimit).toHaveBeenCalledWith(expect.objectContaining({ namespace: "api:mcp:auth" }));
    expect(applyRateLimit).not.toHaveBeenCalled();
  });

  test("rejects a token minted for a different resource server", async () => {
    const result = await authenticateWithAudience("https://other.example.com/api");

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(401);
    }
  });

  test("rejects a token carrying no audience at all", async () => {
    const result = await authenticateWithAudience(undefined);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(401);
    }
  });
});
