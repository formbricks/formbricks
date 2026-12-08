import { NextRequest } from "next/server";
import { vi } from "vitest";
import { ApiKeyPermission } from "@formbricks/database/prisma";

/** What the user read returns for a connection with a grant (ENG-7149); its content is the guard's. */
/** Tokens are issued after the grant they are checked against (`isIssuedUnderGrant`). */
export const GRANT_CREATED_AT = new Date("2026-11-01T00:00:00.000Z");
export const TOKEN_IAT = GRANT_CREATED_AT.getTime() / 1000 + 60;
export const GRANT_ROWS = [{ access: "all", permissions: {}, createdAt: GRANT_CREATED_AT }];
const { getJwksMock, verifyBearerTokenMock, userFindUniqueMock, warnMock } = vi.hoisted(() => ({
  getJwksMock: vi.fn(),
  verifyBearerTokenMock: vi.fn(),
  userFindUniqueMock: vi.fn(),
  warnMock: vi.fn(),
}));

vi.mock("better-auth/oauth2", async (importOriginal) => ({
  ...(await importOriginal<typeof import("better-auth/oauth2")>()),
  getJwks: getJwksMock,
}));

vi.mock("@better-auth/oauth-provider/resource-client", () => ({
  oauthProviderResourceClient: vi.fn(() => ({
    getActions: () => ({
      verifyBearerToken: verifyBearerTokenMock,
    }),
  })),
}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    user: {
      findUnique: userFindUniqueMock,
    },
    // This file's mock replaces the global one in vitestSetup, so it needs its own no-op
    // `oauthResource`: Better Auth 1.7 seeds resources when the oauthProvider plugin initialises,
    // which importing ./auth triggers, and without it the adapter throws an unhandled
    // `Model oauthResource does not exist in the database` alongside a passing suite.
    oauthResource: {
      findMany: () => Promise.resolve([]),
      findFirst: () => Promise.resolve(null),
      findUnique: () => Promise.resolve(null),
      create: (args: { data: unknown }) => Promise.resolve(args.data),
      createMany: () => Promise.resolve({ count: 0 }),
      update: (args: { data: unknown }) => Promise.resolve(args.data),
      upsert: (args: { create: unknown }) => Promise.resolve(args.create),
    },
  },
}));

vi.mock("@/modules/api/lib/api-key-auth", () => ({
  authenticateApiKeyFromHeaders: vi.fn(),
  getBearerTokenFromHeaders: vi.fn((headers: Headers) => {
    const authorization = headers.get("authorization");
    return authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length).trim() : null;
  }),
}));

vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyIPRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
  applyRateLimit: vi.fn().mockResolvedValue(undefined),
}));

// Only the env-dependent URL getters are stubbed; the scope constants come from the real module.
// Re-declaring them here would assert the mock against itself and mask scope drift — which is how
// the challenge list silently diverged from the protected-resource metadata (ENG-2175).
vi.mock("@/modules/auth/lib/oauth-urls", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth/lib/oauth-urls")>()),
  getAuthIssuerUrl: vi.fn(() => "https://app.example.com/api/auth"),
  getMcpOrigin: vi.fn(() => "https://app.example.com"),
  getMcpOAuthJwksUrl: vi.fn(() => "http://formbricks:3000/api/auth/jwks"),
  getMcpProtectedResourceMetadataUrl: vi.fn(
    () => "https://app.example.com/.well-known/oauth-protected-resource/api/mcp"
  ),
  getMcpResourceUrl: vi.fn(() => "https://app.example.com/api/mcp"),
  getOAuthUserInfoUrl: vi.fn(() => "https://app.example.com/api/auth/oauth2/userinfo"),
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    withContext: vi.fn(() => ({
      warn: warnMock,
      error: vi.fn(),
    })),
  },
}));

// Imported dynamically so it resolves against the partially-mocked module above rather than being
// hoisted past it.
export const { MCP_CHALLENGE_SCOPE, getMcpOAuthJwksUrl } = await import("@/modules/auth/lib/oauth-urls");

// Two comma-separated quoted auth-params, per the `#auth-param` list grammar in RFC 9110 §11.6.1 (#8718).
// Cases that care about the challenge's *shape* assert this rather than the whole string, so they do not
// have to be rewritten every time the advertised scope list changes; the exact value is pinned once, from
// the real constant, in app/api/mcp/route.test.ts.
export const CHALLENGE_GRAMMAR = /^Bearer resource_metadata="[^"]+", scope="[^"]+"$/;

// Every mocked payload below carries `aud`, because every real token does — the authorization server
// always stamps the resource a token was minted for. A fixture without it would sail past the
// audience binding that production tokens have to satisfy, and the suite would be asserting against a
// token shape that cannot exist.
export const MCP_AUDIENCE = "https://app.example.com/api/mcp";
// The AS's own UserInfo endpoint, which it adds to `aud` as an implicit second resource whenever
// `openid` is in scope. Derived from the mocked issuer above.
export const USERINFO_AUDIENCE = "https://app.example.com/api/auth/oauth2/userinfo";

export const apiKeyAuth = {
  type: "apiKey" as const,
  apiKeyId: "key_1",
  organizationId: "org_1",
  organizationAccess: {
    accessControl: { read: true, write: true },
  },
  workspacePermissions: [
    {
      workspaceId: "workspace_1",
      workspaceName: "Workspace",
      permission: ApiKeyPermission.write,
    },
  ],
};

export function createRequest(
  url = "http://localhost/api/mcp",
  headers: Record<string, string> = {}
): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    headers,
  });
}

export const {
  authenticateMcpRequest,
  getMcpAuthentication,
  getMcpRequestId,
  handleAuthenticatedMcpRequest,
} = await import("./auth");
export const { authenticateApiKeyFromHeaders } = await import("@/modules/api/lib/api-key-auth");
export const { applyIPRateLimit, applyRateLimit } = await import("@/modules/core/rate-limit/helpers");

export { getJwksMock, verifyBearerTokenMock, userFindUniqueMock, warnMock };
