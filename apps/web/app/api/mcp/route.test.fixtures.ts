import type { NextRequest as TNextRequest } from "next/server";
import { beforeEach, vi } from "vitest";

export const { NextRequest } = await import("next/server");

export const { ApiKeyPermission } = await import("@formbricks/database/prisma");

export const { V3_REQUEST_ARRAY_MAX_ITEMS } = await import("@/app/api/v3/lib/array-budget");

export const { buildV3AuditLog, queueV3AuditLog } = await import("@/app/api/v3/lib/audit");

export const { createdResponse, problemBadRequest, successListResponse, successResponse } =
  await import("@/app/api/v3/lib/response");

export const { createV3SurveyResponseFromRawInput, listV3Surveys, validateV3SurveyFromRawInput } =
  await import("@/app/api/v3/surveys/lib/operations");

export const { DEFAULT_REQUEST_BODY_LIMIT_BYTES } = await import("@/app/lib/api/request-body");

export const { authenticateApiKeyFromHeaders } = await import("@/modules/api/lib/api-key-auth");

export const { applyIPRateLimit, applyRateLimit } = await import("@/modules/core/rate-limit/helpers");

export const { POST } = await import("./route");

/** The fields of a JSON-RPC response these tests read. */
type TMcpMessage = {
  error?: unknown;
  result: {
    isError?: boolean;
    tools: { name: string; inputSchema: { properties: Record<string, unknown> } }[];
    structuredContent: Record<string, unknown> & { error?: unknown };
  };
};

const { getJwksMock, verifyBearerTokenMock, userFindUniqueMock } = vi.hoisted(() => ({
  getJwksMock: vi.fn(),
  verifyBearerTokenMock: vi.fn(),
  userFindUniqueMock: vi.fn(),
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

vi.mock("@/modules/auth/lib/auth", () => ({
  auth: {},
}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    user: {
      findUnique: userFindUniqueMock,
    },
  },
}));

// Only the env-dependent URL getters are mocked. The scope constants are the real ones: the route's
// minimum-scope gate and its WWW-Authenticate challenge are both derived from them, so literals here
// would test a world production doesn't have and mask scope drift (ENG-2175).
vi.mock("@/modules/auth/lib/oauth-urls", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth/lib/oauth-urls")>()),
  getAuthIssuerUrl: () => "http://localhost/api/auth",
  getMcpOrigin: () => "http://localhost",
  getMcpOAuthJwksUrl: () => "http://formbricks:3000/api/auth/jwks",
  getMcpProtectedResourceMetadataUrl: () => "http://localhost/.well-known/oauth-protected-resource/api/mcp",
  getMcpResourceUrl: () => "http://localhost/api/mcp",
}));

const { MCP_CHALLENGE_SCOPE } = await import("@/modules/auth/lib/oauth-urls");

// The auth-params are comma-separated per RFC 9110 §11.6.1 (#8718): asserting the whole string is what
// keeps the separator from regressing, since a strict client parser needs it to read `resource_metadata`.
// The scope list interpolates the real constant, so this stays honest as the advertised scopes change.
// Real tokens always carry `aud`; the resource server rejects any token not minted for it, so the
// fixtures have to look like something the authorization server would actually issue.
const MCP_AUDIENCE = "http://localhost/api/mcp";

const EXPECTED_CHALLENGE = `Bearer resource_metadata="http://localhost/.well-known/oauth-protected-resource/api/mcp", scope="${MCP_CHALLENGE_SCOPE}"`;

vi.mock("@/modules/api/lib/api-key-auth", () => ({
  authenticateApiKeyFromHeaders: vi.fn(),
  getBearerTokenFromHeaders: vi.fn((headers: Headers) => {
    const authorization = headers.get("authorization");
    return authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : null;
  }),
}));

vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyIPRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
  applyRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
}));

vi.mock("@/app/api/v3/surveys/lib/operations", () => ({
  archiveV3Survey: vi.fn(),
  createV3SurveyResponseFromRawInput: vi.fn(),
  deleteV3Survey: vi.fn(),
  getV3Survey: vi.fn(),
  listV3Surveys: vi.fn(),
  patchV3SurveyResponse: vi.fn(),
  restoreV3Survey: vi.fn(),
  validateV3SurveyFromRawInput: vi.fn(),
}));

/**
 * Mocked for the same reason the survey operations above are: this file tests the route, not the
 * operations behind it. It is also load-bearing — the real module reaches `@/app/lib/pipelines` and
 * so `@formbricks/jobs`, which does not load under this config, exactly as every other test whose
 * graph touches the pipeline mocks it out.
 */
vi.mock("@/app/api/v3/responses/lib/operations", () => ({
  batchDeleteV3Responses: vi.fn(),
  countV3ResponsesOperation: vi.fn(),
  createV3ResponseFromRawInput: vi.fn(),
  deleteV3Response: vi.fn(),
  getV3Response: vi.fn(),
  listV3Responses: vi.fn(),
  updateV3ResponseFromRawInput: vi.fn(),
}));

// Mocked like the other operations: this file tests the route, and the real module reaches the repository.
vi.mock("@/app/api/v3/creatives/lib/operations", () => ({
  archiveV3Creative: vi.fn(),
  createV3Creative: vi.fn(),
  deleteV3Creative: vi.fn(),
  duplicateV3Creative: vi.fn(),
  getV3Creative: vi.fn(),
  getV3CreativeStats: vi.fn(),
  listV3Creatives: vi.fn(),
  patchV3Creative: vi.fn(),
  restoreV3Creative: vi.fn(),
}));

vi.mock("@/app/api/v3/responses/lib/validate-operations", () => ({
  validateV3ResponseFromRawInput: vi.fn(),
}));

vi.mock("@/app/api/v3/lib/audit", () => ({
  buildV3AuditLog: vi.fn(),
  queueV3AuditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    withContext: vi.fn(() => ({
      error: vi.fn(),
      warn: vi.fn(),
    })),
  },
}));

const apiKeyAuth = {
  type: "apiKey" as const,
  apiKeyId: "key_1",
  organizationId: "org_1",
  organizationAccess: {
    accessControl: { read: true, write: true },
  },
  workspacePermissions: [
    {
      workspaceId: "clxx1234567890123456789012",
      workspaceName: "Workspace",
      permission: ApiKeyPermission.write,
    },
  ],
};

function createMcpRequest(
  body: Record<string, unknown> | Record<string, unknown>[],
  headers: Record<string, string> = {}
): TNextRequest {
  return new NextRequest("http://localhost/api/mcp", {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": "2025-06-18",
      "x-api-key": "fbk_test",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

async function readMcpResponse(response: Response): Promise<TMcpMessage> {
  const text = await response.text();
  const dataLine = text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith("data:"));

  const message: TMcpMessage = JSON.parse(dataLine ? dataLine.slice("data:".length).trim() : text);
  return message;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(authenticateApiKeyFromHeaders).mockResolvedValue(apiKeyAuth);
  vi.mocked(applyRateLimit).mockResolvedValue({ allowed: true });
  vi.mocked(applyIPRateLimit).mockResolvedValue({ allowed: true });
  userFindUniqueMock.mockResolvedValue({
    isActive: true,
    mcpGrants: [
      {
        access: "all",
        permissions: { surveys: "write", workflows: "write" },
        createdAt: new Date("2026-11-01T00:00:00.000Z"),
      },
    ],
  });
  getJwksMock.mockResolvedValue({ keys: [] });
  verifyBearerTokenMock.mockResolvedValue({
    iat: Date.parse("2026-11-02T00:00:00.000Z") / 1000,
    aud: MCP_AUDIENCE,
    sub: "user_1",
    email: "person@example.com",
    name: "Person",
    scope: "openid profile email surveys:read surveys:write",
    exp: Math.floor(Date.now() / 1000) + 900,
    azp: "client_1",
  });
  vi.mocked(listV3Surveys).mockResolvedValue(
    successListResponse([], { limit: 20, nextCursor: null, totalCount: 0 }, { requestId: "req_mcp" })
  );
});

export {
  type TMcpMessage,
  getJwksMock,
  verifyBearerTokenMock,
  userFindUniqueMock,
  MCP_CHALLENGE_SCOPE,
  MCP_AUDIENCE,
  EXPECTED_CHALLENGE,
  apiKeyAuth,
  createMcpRequest,
  readMcpResponse,
};
