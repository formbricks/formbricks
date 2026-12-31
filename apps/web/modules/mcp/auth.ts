import "server-only";
import type { AuthInfo } from "@modelcontextprotocol/server";
import type { NextRequest } from "next/server";
import { logger } from "@formbricks/logger";
import { problemBadRequest, problemForbidden, problemInternalError } from "@/app/api/v3/lib/response";
import { type TAuthorizationMcpCredential, withAuthorizationSurface } from "@/lib/authorization/context";
import { parseApiKeyV2 } from "@/lib/crypto";
import { getRequestPathname, getRequestSearchParams } from "@/lib/request-scope/path";
import { loggableError } from "@/lib/utils/loggable-error";
import { getBearerTokenFromHeaders } from "@/modules/api/lib/api-key-auth";
import { getMcpOrigin } from "@/modules/auth/lib/oauth-urls";
import { authenticateMcpApiKey } from "./auth-api-key";
import { authenticateMcpOAuthBearer } from "./auth-oauth";
import { rejectUnauthenticatedMcpRequest, withMcpResponseHeaders } from "./auth-refusal";
import type { TMcpAuthInfo, TMcpAuthenticationResult } from "./auth-types";

export type { TMcpAuthInfo, TMcpRequestGrant, TMcpToolContext } from "./auth-types";
export {
  getMcpToolAuthInfo,
  getMcpAuthentication,
  getMcpRequestId,
  hasMcpScopes,
  isMcpDashboardViewerOnly,
  hasAnyMcpScope,
} from "./tool-auth";
export {
  withMcpResponseHeaders,
  withInsufficientScopeChallenge,
  createMcpScopeNotPermittedResponse,
  createMcpRoleNotPermittedResponse,
  createMcpNotPermittedResponse,
} from "./auth-refusal";

const QUERY_CREDENTIAL_PARAMS = new Set([
  "api_key",
  "apikey",
  "x-api-key",
  "access_token",
  "token",
  "authorization",
]);

function getRequestId(request: NextRequest): string {
  return request.headers.get("x-request-id") ?? crypto.randomUUID();
}

function getPublicOrigin(): string {
  return getMcpOrigin();
}

function hasQueryCredentials(searchParams: URLSearchParams): boolean {
  return Array.from(searchParams.keys()).some((param) => QUERY_CREDENTIAL_PARAMS.has(param.toLowerCase()));
}

function isOriginAllowed(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) {
    return true;
  }

  try {
    return new URL(origin).origin === getPublicOrigin();
  } catch {
    return false;
  }
}

export async function authenticateMcpRequest(request: NextRequest): Promise<TMcpAuthenticationResult> {
  const requestId = getRequestId(request);
  const instance = getRequestPathname(request);
  const log = logger.withContext({ requestId, path: instance, method: request.method });

  if (hasQueryCredentials(getRequestSearchParams(request))) {
    log.warn({ statusCode: 400 }, "MCP API key supplied in query parameters");
    return {
      ok: false,
      requestId,
      response: problemBadRequest(requestId, "API keys must be sent in headers, not query parameters", {
        instance,
        invalid_params: [
          {
            name: "query",
            reason: "Send the API key with x-api-key or Authorization: Bearer.",
          },
        ],
      }),
    };
  }

  if (!isOriginAllowed(request)) {
    log.warn({ statusCode: 403, origin: request.headers.get("origin") }, "MCP origin validation failed");
    return {
      ok: false,
      requestId,
      response: problemForbidden(requestId, "Cross-origin MCP requests are not allowed", instance),
    };
  }

  try {
    const xApiKey = request.headers.get("x-api-key")?.trim();
    if (xApiKey) {
      return await authenticateMcpApiKey(request, requestId, log);
    }

    const bearerToken = getBearerTokenFromHeaders(request.headers);
    if (!bearerToken) {
      return await rejectUnauthenticatedMcpRequest({
        requestId,
        instance,
        log,
        detail: "API key or OAuth access token required",
        logMessage: "MCP authentication credentials missing",
      });
    }

    if (parseApiKeyV2(bearerToken)) {
      return await authenticateMcpApiKey(request, requestId, log);
    }

    return await authenticateMcpOAuthBearer(bearerToken, requestId, instance, log);
  } catch (error) {
    log.error({ error: loggableError(error), statusCode: 500 }, "MCP API authentication unexpected error");
    return {
      ok: false,
      requestId,
      response: problemInternalError(requestId, "An unexpected error occurred.", instance),
    };
  }
}

/**
 * Verified connection identity for every OAuth request. Knowledge Graphs are organization resources: an
 * All access grant reaches them through the user's own authority, a grant that selects organizations
 * through `organization->mcp_reach`, and a grant that selects workspaces not at all.
 */
const getAuthorizationMcpCredential = (authInfo: TMcpAuthInfo): TAuthorizationMcpCredential | undefined => {
  if (authInfo.extra.authMethod !== "oauth") return undefined;
  const { grant, formbricksAuthentication } = authInfo.extra;
  const userId =
    formbricksAuthentication && "user" in formbricksAuthentication
      ? formbricksAuthentication.user?.id
      : undefined;
  if (!grant || !userId) throw new Error("An MCP credential must belong to a signed-in user");
  return { id: grant.id, userId };
};

export async function handleAuthenticatedMcpRequest(
  request: NextRequest,
  handler: (request: Request) => Promise<Response>
): Promise<Response> {
  const authResult = await authenticateMcpRequest(request);
  if (!authResult.ok) {
    return authResult.response;
  }

  (request as Request & { auth?: AuthInfo }).auth = authResult.authInfo;
  const credential = getAuthorizationMcpCredential(authResult.authInfo);
  const response = await withAuthorizationSurface("mcp", () => handler(request), {
    mcpGrant: authResult.authInfo.extra.grant?.access === "all" ? undefined : credential,
    mcpCredential: credential,
  });
  return withMcpResponseHeaders(response, authResult.requestId);
}
