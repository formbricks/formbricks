import "server-only";
import type { NextRequest } from "next/server";
import { logger } from "@formbricks/logger";
import type { TAuthenticationApiKey } from "@formbricks/types/auth";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { isStoredFlagEnabled } from "@formbricks/types/stored-flag";
import { problemTooManyRequests } from "@/app/api/v3/lib/response";
import { getRequestPathname } from "@/lib/request-scope/path";
import { loggableError } from "@/lib/utils/loggable-error";
import { authenticateApiKeyFromHeaders } from "@/modules/api/lib/api-key-auth";
import { MCP_READ_SCOPES, MCP_WRITE_SCOPES } from "@/modules/auth/lib/oauth-urls";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { rejectUnauthenticatedMcpRequest } from "./auth-refusal";
import type { TMcpAuthInfo, TMcpAuthenticationResult } from "./auth-types";

/**
 * Existing workspace families follow the key's workspace permissions. Knowledge Graph scopes are
 * derived separately from its explicit organization-level Knowledge Graph Read/Manage flag. Organization
 * grants add only organization:write; they cannot turn workspace read permissions into write scopes.
 *
 * Existing workspace families include `responses:*` (ENG-2862) and `dashboards:*` (ENG-6581). The
 * scope only opens the tool, and the operation behind it still checks the key's
 * permission on the workspace it names — exactly what the same key gets over REST. The PII argument
 * that gives responses their own scope is about the **OAuth** path, where a user grants scopes at
 * consent and a token minted for surveys must not silently carry respondent answers — that is handled
 * by the scope being separately grantable, not by omitting it here.
 */
function getMcpScopes(authentication: TAuthenticationApiKey): string[] {
  const accessControl = authentication.organizationAccess.accessControl;
  const contactDirectories = authentication.organizationAccess.contactDirectories;
  const canWrite = authentication.workspacePermissions.some(
    (permission) => permission.permission === "write" || permission.permission === "manage"
  );

  const organizationWriteScopes =
    isStoredFlagEnabled(contactDirectories?.write) || isStoredFlagEnabled(accessControl?.write)
      ? ["organization:write"]
      : [];
  const workspaceScopes = canWrite
    ? [...MCP_READ_SCOPES, ...MCP_WRITE_SCOPES]
    : [...MCP_READ_SCOPES, ...organizationWriteScopes];
  const generic =
    authentication.workspacePermissions.length ||
    contactDirectories?.read ||
    contactDirectories?.write ||
    accessControl?.read ||
    accessControl?.write
      ? workspaceScopes.filter((scope) => !scope.startsWith("knowledgeGraphs:"))
      : [];
  return [...generic, ...(authentication.knowledgeGraphScopes ?? [])];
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
  const instance = getRequestPathname(request);
  const authentication = await authenticateApiKeyFromHeaders(request.headers, {
    allowKnowledgeGraphOnlyApiKey: true,
    allowOrganizationOnlyApiKey: true,
    requireNoWorkspaceGrants: true,
  });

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
