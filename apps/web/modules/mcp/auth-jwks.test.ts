import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { type Server, createServer } from "node:http";
import { type AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  GRANT_ROWS,
  MCP_AUDIENCE,
  applyIPRateLimit,
  applyRateLimit,
  authenticateMcpRequest,
  createRequest,
  getJwksMock,
  getMcpOAuthJwksUrl,
  userFindUniqueMock,
  verifyBearerTokenMock,
  warnMock,
} from "./auth-test-fixtures";

// Better Auth reshapes a failed JWKS load inside `verifyBearerToken` — a 403 becomes a bare
// `Error("Jwks failed: Forbidden")`, an unreachable endpoint's `TypeError` becomes a
// bare `Error("JWKS fetch failed")` — so a hand-built rejection cannot show what production logs. Here the real
// `getJwks` and `verifyBearerToken` run against a live local endpoint.
describe("MCP OAuth JWKS loading against the real Better Auth verifier", () => {
  const ISSUER = "https://app.example.com/api/auth";
  const KID = "key_1";
  let server: Server;
  let origin: string;
  let unreachableUrl: string;
  let jwksRequests: number;
  let token: string;
  let realOAuth2: typeof import("better-auth/oauth2");

  beforeAll(async () => {
    realOAuth2 = await vi.importActual<typeof import("better-auth/oauth2")>("better-auth/oauth2");

    const keyPair = await generateKeyPair("ES256");
    const publicJwk = { ...(await exportJWK(keyPair.publicKey)), kid: KID, alg: "ES256", use: "sig" };
    token = await new SignJWT({ scope: "surveys:read", azp: "client_1" })
      .setProtectedHeader({ alg: "ES256", typ: "at+jwt", kid: KID })
      .setIssuer(ISSUER)
      .setAudience(MCP_AUDIENCE)
      .setSubject("user_1")
      .setIssuedAt()
      .setExpirationTime("15m")
      .sign(keyPair.privateKey);

    server = createServer((request, response) => {
      if (request.url === "/jwks") {
        jwksRequests++;
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ keys: [publicJwk] }));
      } else if (request.url === "/login-page") {
        // A proxy that answers 200 with its own sign-in page instead of the key set.
        response.setHeader("content-type", "text/html");
        response.end("<html>Sign in</html>");
      } else {
        // A reverse proxy's IP allowlist refusing this server.
        response.statusCode = 403;
        response.end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    unreachableUrl = `http://127.0.0.1:${(closed.address() as AddressInfo).port}/jwks`;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    jwksRequests = 0;
    // Set per test: the global setup resets every mock before each one.
    getJwksMock.mockImplementation(realOAuth2.getJwks);
    verifyBearerTokenMock.mockImplementation(realOAuth2.verifyBearerToken);
    userFindUniqueMock.mockResolvedValue({
      isActive: true,
      memberships: [{ role: "member" }],
      mcpGrants: GRANT_ROWS,
    });
    vi.mocked(applyRateLimit).mockResolvedValue({ allowed: true });
    vi.mocked(applyIPRateLimit).mockResolvedValue({ allowed: true });
  });

  async function authenticateAgainst(jwksUrl: string, bearerToken = token) {
    vi.mocked(getMcpOAuthJwksUrl).mockReturnValue(jwksUrl);
    return authenticateMcpRequest(
      createRequest("http://localhost/api/mcp", { authorization: `Bearer ${bearerToken}` })
    );
  }

  test("accepts a valid token and fetches the key set once", async () => {
    const result = await authenticateAgainst(`${origin}/jwks`);

    expect(result.ok).toBe(true);
    // verifyBearerToken read the set the pre-load cached instead of fetching it a second time.
    expect(jwksRequests).toBe(1);
  });

  test.each([
    { failure: "a 403 from the JWKS endpoint", path: "/forbidden", errorName: "Error", errorCode: undefined },
    {
      // Better Auth 1.7.29 catches the fetch `TypeError` itself, logs it to its own logger, and rethrows a
      // bare `Error("JWKS fetch failed")` with no `cause`, so the refused-connection code no longer
      // reaches us. `failureSource: "jwks_fetch"` still tells the operator which step failed.
      failure: "an unreachable JWKS endpoint",
      path: null,
      errorName: "Error",
      errorCode: undefined,
    },
    {
      failure: "a 200 that is not a key set",
      path: "/login-page",
      errorName: "JWKSInvalid",
      errorCode: "ERR_JWKS_INVALID",
    },
  ])("logs $failure as a JWKS failure", async ({ path, errorName, errorCode }) => {
    const result = await authenticateAgainst(path === null ? unreachableUrl : `${origin}${path}`);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(401);
    }
    // Exactly this context and nothing else: the raw error, whose message can name internal hosts,
    // never reaches the log.
    expect(warnMock).toHaveBeenCalledTimes(1);
    expect(warnMock).toHaveBeenCalledWith(
      { errorCode, errorName, failureSource: "jwks_fetch", statusCode: 401 },
      "MCP OAuth authentication failed"
    );
  });

  test("still logs a token that is not a JWS as a token failure while the JWKS is unreachable", async () => {
    const result = await authenticateAgainst(unreachableUrl, "opaque_access_token");

    expect(result.ok).toBe(false);
    expect(warnMock).toHaveBeenCalledWith(
      { errorCode: undefined, errorName: "APIError", failureSource: "token_verification", statusCode: 401 },
      "MCP OAuth authentication failed"
    );
  });
});
