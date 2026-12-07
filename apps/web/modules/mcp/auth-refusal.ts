import "server-only";
import { logger } from "@formbricks/logger";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { problemForbidden, problemTooManyRequests, problemUnauthorized } from "@/app/api/v3/lib/response";
import { loggableError } from "@/lib/utils/loggable-error";
import { MCP_CHALLENGE_SCOPE, getMcpProtectedResourceMetadataUrl } from "@/modules/auth/lib/oauth-urls";
import { applyIPRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import type { TMcpAuthenticationResult } from "./auth-types";

export function withMcpResponseHeaders(response: Response, requestId: string): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Request-Id", requestId);
  headers.set("Cache-Control", "private, no-store");

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function withOAuthChallenge(response: Response, scope = MCP_CHALLENGE_SCOPE): Response {
  const headers = new Headers(response.headers);
  // Comma-separated auth-params, per the `#auth-param` list grammar in RFC 9110 §11.6.1 (as used by
  // RFC 6750 and RFC 9728). Space-separated, a strict parser reads the whole tail as one malformed
  // param and misses `resource_metadata` — the pointer MCP clients follow to discover this server.
  headers.set(
    "WWW-Authenticate",
    `Bearer resource_metadata="${getMcpProtectedResourceMetadataUrl()}", scope="${scope}"`
  );

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function withInsufficientScopeChallenge(response: Response, scopes: string[]): Response {
  const headers = new Headers(response.headers);
  const requiredScopes = scopes.join(" ");
  headers.set(
    "WWW-Authenticate",
    [
      'Bearer error="insufficient_scope"',
      `scope="${requiredScopes}"`,
      `resource_metadata="${getMcpProtectedResourceMetadataUrl()}"`,
      'error_description="The OAuth access token does not include the required MCP scope."',
    ].join(", ")
  );

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function rateLimitUnauthenticatedMcpRequest(
  requestId: string,
  log: ReturnType<typeof logger.withContext>
): Promise<Response | null> {
  try {
    await applyIPRateLimit(rateLimitConfigs.api.mcpAuth);
    return null;
  } catch (error) {
    log.warn({ error: loggableError(error), statusCode: 429 }, "MCP unauthenticated rate limit exceeded");
    return problemTooManyRequests(
      requestId,
      error instanceof Error ? error.message : "Rate limit exceeded",
      error instanceof TooManyRequestsError ? error.retryAfter : undefined
    );
  }
}

/**
 * The shared refusal for a request that failed to authenticate: charge the unauthenticated rate-limit
 * bucket first (so a bad credential cannot be retried for free), then answer 401 with the discovery
 * challenge.
 *
 * `detail` is what the caller is told and defaults to the same opaque string for every OAuth failure
 * — expired, forged, wrong audience and inactive user are deliberately indistinguishable. The reason
 * lives in `logMessage`/`logContext` instead, where it is useful to us and not to an attacker.
 */
export async function rejectUnauthenticatedMcpRequest(params: {
  requestId: string;
  instance: string;
  log: ReturnType<typeof logger.withContext>;
  logMessage: string;
  detail?: string;
  logContext?: Record<string, unknown>;
}): Promise<TMcpAuthenticationResult> {
  const { requestId, instance, log, logMessage, detail = "Invalid OAuth access token", logContext } = params;

  const rateLimitResponse = await rateLimitUnauthenticatedMcpRequest(requestId, log);
  if (rateLimitResponse) {
    return { ok: false, requestId, response: rateLimitResponse };
  }

  // statusCode last: a caller's context must not be able to relabel the status this actually returns.
  log.warn({ ...logContext, statusCode: 401 }, logMessage);
  return {
    ok: false,
    requestId,
    response: withOAuthChallenge(problemUnauthorized(requestId, detail, instance)),
  };
}

/**
 * The refusal for a tool whose permissions the token's scopes don't reach: the scopes cap the grant
 * (ADR-0041), so this is the grant-style "Not permitted", naming the permissions (`needs`), and saying the
 * client must be reconnected, since only a new consent gives the token more scopes. The scopes the token
 * lacks are named in `detail` too, not only in the `WWW-Authenticate` challenge, because the tool path
 * cannot carry a header: the guard hands this Response to `responseToMcpToolResult`, which serializes the
 * JSON body into a JSON-RPC result and drops every header. The challenge (every scope the tool needs) is
 * still set for the transport-level 403, where the header does reach clients.
 */
export function createMcpScopeNotPermittedResponse(
  requestId: string,
  {
    needs,
    missingScopes,
    challengeScopes,
    anyOf = false,
  }: { needs: string; missingScopes: string[]; challengeScopes: string[]; anyOf?: boolean }
): Response {
  const scopes = missingScopes.join(" ");
  let lacks = `lacks the scope ${scopes}`;
  if (anyOf) lacks = `lacks every one of the scopes ${scopes}`;
  else if (missingScopes.length > 1) lacks = `lacks the scopes ${scopes}`;
  return withInsufficientScopeChallenge(
    problemForbidden(
      requestId,
      `Not permitted: the user's grant to this MCP client can't include ${needs}, because its OAuth token ${lacks}. Ask the user to reconnect the client and give it this access.`,
      "/api/mcp"
    ),
    challengeScopes
  );
}

/**
 * The refusal of a tool to a Dashboard viewer's token, whose scopes the role trims to `dashboards:read`
 * (ADR-0025). Unlike {@link createMcpScopeNotPermittedResponse}, it doesn't ask for a reconnect, which
 * can't help, and carries no `WWW-Authenticate` challenge: the role caps it, as the consent screen and
 * Edit say for the levels a viewer can't pick.
 */
export function createMcpRoleNotPermittedResponse(
  requestId: string,
  needs: string,
  { readsThroughDashboard }: { readsThroughDashboard: boolean }
): Response {
  // Only a tool a viewer may call through a dashboard gets the dashboardId hint: for any other, there is
  // nothing the client could pass that the role allows.
  const hint = readsThroughDashboard
    ? " A Dashboard viewer reads charts through a dashboard: pass its dashboardId."
    : "";
  return problemForbidden(
    requestId,
    `Not permitted: the user's Dashboard viewer role can't give this MCP client ${needs}, and reconnecting the client won't change that.${hint}`,
    "/api/mcp"
  );
}

/**
 * The refusal for a tool the grant does not cover (ADR-0041). Unlike an insufficient scope, it carries no
 * `WWW-Authenticate` challenge: re-authorizing for more scopes would not help, the user has to change the
 * grant. `detail` names what the grant would have to give, so an agent can tell the user what to change.
 * The `code` stays `forbidden`, from the published vocabulary; `detail` starting "Not permitted" is what
 * tells it apart from a refusal by the user's own role.
 */
export function createMcpNotPermittedResponse(requestId: string, needs: string): Response {
  return problemForbidden(
    requestId,
    `Not permitted: the user's grant to this MCP client does not give ${needs}. Ask the user to give the client this access.`,
    "/api/mcp"
  );
}
