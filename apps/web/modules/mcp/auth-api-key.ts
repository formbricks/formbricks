import "server-only";
import type { NextRequest } from "next/server";
import { logger } from "@formbricks/logger";
import type { TAuthenticationApiKey } from "@formbricks/types/auth";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { problemTooManyRequests } from "@/app/api/v3/lib/response";
import { loggableError } from "@/lib/utils/loggable-error";
import { authenticateApiKeyFromHeaders } from "@/modules/api/lib/api-key-auth";
import { MCP_READ_SCOPES, MCP_WRITE_SCOPES } from "@/modules/auth/lib/oauth-urls";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { rejectUnauthenticatedMcpRequest } from "./auth-refusal";
import type { TMcpAuthInfo, TMcpAuthenticationResult } from "./auth-types";

/**
 * Scopes for the API-key path, derived from the key's workspace permissions: every read scope always,
 * and every write scope once the key holds `write` or `manage` on any workspace.
 *
 * Every family is granted, `responses:*` (ENG-2862) and `dashboards:*` (ENG-6581) included, because it
 * widens nothing: the scope only opens the tool, and the operation behind it still checks the key's
 * permission on the workspace it names — exactly what the same key gets over REST. The PII argument
 * that gives responses their own scope is about the **OAuth** path, where a user grants scopes at
 * consent and a token minted for surveys must not silently carry respondent answers — that is handled
 * by the scope being separately grantable, not by omitting it here.
 */
function getMcpScopes(authentication: TAuthenticationApiKey): string[] {
  const canWrite = authentication.workspacePermissions.some(
    (permission) => permission.permission === "write" || permission.permission === "manage"
  );

  return canWrite ? [...MCP_READ_SCOPES, ...MCP_WRITE_SCOPES] : [...MCP_READ_SCOPES];
}

function createApiKeyMcpAuthInfo(authentication: TAuthenticationApiKey, requestId: string): TMcpAuthInfo {
  return {
    token: authentication.apiKeyId,
    clientId: authentication.apiKeyId,
    scopes: getMcpScopes(authentication),
    extra: {
      formbricksAuthentication: authentication,
      requestId,
      authMethod: "apiKey",
    },
  };
}

export async function authenticateMcpApiKey(
  request: NextRequest,
  requestId: string,
  log: ReturnType<typeof logger.withContext>
): Promise<TMcpAuthenticationResult> {
  const instance = request.nextUrl.pathname;
  const authentication = await authenticateApiKeyFromHeaders(request.headers);

  if (!authentication) {
    return await rejectUnauthenticatedMcpRequest({
      requestId,
      instance,
      log,
      detail: "API key or OAuth access token required",
      logMessage: "MCP API key authentication failed",
    });
  }

  try {
    await applyRateLimit(rateLimitConfigs.api.v3, authentication.apiKeyId);
  } catch (error) {
    log.warn(
      { error: loggableError(error), statusCode: 429, apiKeyId: authentication.apiKeyId },
      "MCP API rate limit exceeded"
    );
    return {
      ok: false,
      requestId,
      response: problemTooManyRequests(
        requestId,
        error instanceof Error ? error.message : "Rate limit exceeded",
        error instanceof TooManyRequestsError ? error.retryAfter : undefined
      ),
    };
  }

  return {
    ok: true,
    requestId,
    authInfo: createApiKeyMcpAuthInfo(authentication, requestId),
  };
}
