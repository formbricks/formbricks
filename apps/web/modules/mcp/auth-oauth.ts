import "server-only";
import { oauthProviderResourceClient } from "@better-auth/oauth-provider/resource-client";
import { getJwks } from "better-auth/oauth2";
import { type JWTPayload, createLocalJWKSet, decodeProtectedHeader } from "jose";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import type { Session } from "@formbricks/types/auth";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { problemForbidden, problemTooManyRequests } from "@/app/api/v3/lib/response";
import { hasOnlyDashboardViewerRoles } from "@/lib/membership/dashboard-viewer";
import { loggableError } from "@/lib/utils/loggable-error";
import { auth } from "@/modules/auth/lib/auth";
import { trimScopesForDashboardViewer } from "@/modules/auth/lib/dashboard-viewer-oauth-scopes";
import { MCP_GRANT_TOKEN_CLAIM } from "@/modules/auth/lib/mcp-grant-token-claim";
import {
  MCP_RESOURCE_SCOPES,
  getAuthIssuerUrl,
  getMcpOAuthJwksUrl,
  getMcpResourceUrl,
  getOAuthUserInfoUrl,
} from "@/modules/auth/lib/oauth-urls";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { rejectUnauthenticatedMcpRequest, withInsufficientScopeChallenge } from "./auth-refusal";
import type { TMcpAuthInfo, TMcpAuthenticationResult, TMcpRequestGrant } from "./auth-types";
import { parseMcpGrantPermissions } from "./grant";
import { hasAnyMcpScope } from "./tool-auth";

/**
 * RFC 9068 §2.1 media type for a JWT access token. Better Auth stamps it into the JWS header from
 * 1.7 onwards; 1.6 emitted no `typ` at all.
 */
const JWT_ACCESS_TOKEN_TYPE = "at+jwt";

const oauthResourceClient = oauthProviderResourceClient(auth);

const getErrorCode = (error: unknown): string | undefined => {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }

  return typeof error.code === "string" ? error.code : undefined;
};

/**
 * `failureSource` tells an operator which step failed — `jwks_fetch` means this server could not load
 * its own signing keys, which is what `MCP_OAUTH_JWKS_URL` fixes. The raw message is never logged.
 */
const getMcpOAuthFailureDetails = (error: unknown, failureSource: "jwks_fetch" | "token_verification") => {
  const errorName = error instanceof Error ? error.name : "UnknownError";
  const cause = error instanceof Error ? error.cause : undefined;
  const errorCode = getErrorCode(error) ?? getErrorCode(cause);

  return { errorCode, errorName, failureSource };
};

const hasDecodableProtectedHeader = (token: string): boolean => {
  try {
    decodeProtectedHeader(token);
    return true;
  } catch {
    return false;
  }
};

/**
 * Loads the key set before `verifyBearerToken` does, because that call hides how the load failed: an
 * endpoint answering non-2xx becomes a bare `Error("Jwks failed: …")`, and an unreachable one (DNS,
 * refused connection, no hairpin to the public origin) lost its cause. Before Better Auth 1.7.16 its
 * `TypeError` was swallowed into the same `no token payload` 401 as a garbage token; since then it is a
 * bare `Error("JWKS fetch failed")` with no `cause` (the library logs the `TypeError` itself), so its
 * code is not in our log context. `getJwks` is the library's own loader and URL-keyed cache, so it
 * surfaces an error we can classify as `jwks_fetch`, and on success `verifyBearerToken` reads the set
 * cached here instead of fetching again. `createLocalJWKSet` rejects a 200 that is not a key set (a
 * proxy's login page), which the library would otherwise cache and trip over later.
 *
 * Skipped for a token whose header does not decode: `getJwks` would refuse it before fetching, and
 * `verifyBearerToken` rejects it anyway.
 */
async function loadMcpOAuthJwks(
  token: string,
  jwksUrl: string
): Promise<{ ok: true } | { ok: false; error: unknown }> {
  if (!hasDecodableProtectedHeader(token)) {
    return { ok: true };
  }

  try {
    createLocalJWKSet(await getJwks(token, { jwksFetch: jwksUrl }));
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}

function getOAuthScopes(payload: JWTPayload): string[] {
  return typeof payload.scope === "string" ? payload.scope.split(" ").filter(Boolean) : [];
}

/** `aud` is a single string or an array (RFC 7519 §4.1.3); normalise both to a list. */
function toAudienceList(aud: JWTPayload["aud"]): string[] {
  if (typeof aud === "string") {
    return [aud];
  }

  return Array.isArray(aud) ? aud : [];
}

/**
 * Rejects an access token that was not minted for this resource server.
 *
 * `verifyOptions.audience` alone does NOT do this. It is handed to jose, whose `aud` check is a
 * *membership* test — a token carrying `aud: [".../api/mcp", "https://other.example/api"]` passes it
 * and would be accepted here, which is exactly the cross-resource escalation GHSA-p2fr-6hmx-4528
 * describes. RFC 9068 §4 puts the burden on the resource server: it must reject a token whose
 * audience is not itself, so this assert is required regardless of which provider version issued the
 * token.
 *
 * Written as an allow-list rather than "exactly one audience", deliberately. When `openid` is in the
 * granted scopes the authorization server treats its own UserInfo endpoint as an implicit second
 * resource and appends it to `aud` — that is current behaviour, not something the pending provider
 * upgrade introduces — so a perfectly ordinary MCP token is multi-valued. Those two identifiers are
 * the only ones a Formbricks-issued MCP token may carry; anything else means the token was minted
 * for somebody else and must not be honoured here.
 */
function hasAcceptedMcpAudience(payload: JWTPayload): boolean {
  const audiences = toAudienceList(payload.aud);

  const resourceUrl = getMcpResourceUrl();
  if (!audiences.includes(resourceUrl)) {
    return false;
  }

  const acceptedAudiences = new Set([resourceUrl, getOAuthUserInfoUrl()]);
  return audiences.every((audience) => acceptedAudiences.has(audience));
}

function getOAuthClientId(payload: JWTPayload): string | null {
  const azp = payload.azp;
  if (typeof azp === "string" && azp.length > 0) {
    return azp;
  }

  const clientId = payload.client_id;
  return typeof clientId === "string" && clientId.length > 0 ? clientId : null;
}

function payloadToSession(payload: JWTPayload): Session | null {
  if (typeof payload.sub !== "string" || payload.sub.length === 0) {
    return null;
  }

  const expires =
    typeof payload.exp === "number" && Number.isFinite(payload.exp)
      ? new Date(payload.exp * 1000).toISOString()
      : new Date(Date.now() + 15 * 60 * 1000).toISOString();

  return {
    user: {
      id: payload.sub,
      email: typeof payload.email === "string" ? payload.email : null,
      name: typeof payload.name === "string" ? payload.name : null,
    },
    expires,
  };
}

function createOAuthMcpAuthInfo(payload: JWTPayload, requestId: string): TMcpAuthInfo | null {
  const authentication = payloadToSession(payload);
  if (!authentication) {
    return null;
  }

  const clientId = getOAuthClientId(payload) ?? "unknown";
  return {
    token: `oauth:${authentication.user.id}:${clientId}`,
    clientId,
    scopes: getOAuthScopes(payload),
    extra: {
      formbricksAuthentication: authentication,
      requestId,
      authMethod: "oauth",
    },
  };
}

/**
 * What every OAuth request needs to know about its user, in one read: whether the user is active, whether
 * every membership they hold is the Dashboard viewer role (`hasOnlyDashboardViewerRoles`), and the grant
 * the user gave this client (ADR-0041), `null` without one.
 */
async function getOAuthUserStanding(
  userId: string,
  clientId: string
): Promise<{
  isActive: boolean;
  isDashboardViewerOnly: boolean;
  grant: (TMcpRequestGrant & { createdAt: Date }) | null;
}> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      isActive: true,
      memberships: { select: { role: true } },
      mcpGrants: {
        where: { clientId },
        select: { id: true, access: true, permissions: true, createdAt: true },
      },
    },
  });
  const grant = user?.mcpGrants[0];

  return {
    isActive: user?.isActive === true,
    isDashboardViewerOnly: hasOnlyDashboardViewerRoles(user?.memberships ?? []),
    grant: grant
      ? {
          id: grant.id,
          access: grant.access,
          permissions: parseMcpGrantPermissions(grant.permissions),
          createdAt: grant.createdAt,
        }
      : null,
  };
}

/**
 * Whether the token was issued under the grant it is checked against. The grant is keyed on the user and
 * the client, so Revoke followed by a new approval makes a new grant under the same key, and a token from
 * before the Revoke must not pass under it.
 *
 * Every access token names the grant it was issued under (`mcp_grant`, `mcp-grant-token-claim.ts`), or
 * `null` when it was minted while the connection had none, and that is the check: `null` never matches. A
 * token without the claim at all was issued by the release before it, during its last 15 minutes; it
 * passes when it was issued no earlier than its grant was created. That comparison counts
 * whole seconds and reads two clocks (the pod that issued the token, the database that dated the grant),
 * so it needs them in sync. Grants that existed before this release are dated when their connection was
 * made, so those tokens keep working through the upgrade. A token without `iat` is refused.
 */
const isIssuedUnderGrant = (payload: JWTPayload, grant: { id: string; createdAt: Date }): boolean => {
  const issuedUnder = payload[MCP_GRANT_TOKEN_CLAIM];
  if (issuedUnder !== undefined) return issuedUnder === grant.id;
  return typeof payload.iat === "number" && payload.iat >= Math.floor(grant.createdAt.getTime() / 1000);
};

export async function authenticateMcpOAuthBearer(
  token: string,
  requestId: string,
  instance: string,
  log: ReturnType<typeof logger.withContext>
): Promise<TMcpAuthenticationResult> {
  let payload: JWTPayload;
  const jwksUrl = getMcpOAuthJwksUrl();

  const jwks = await loadMcpOAuthJwks(token, jwksUrl);
  if (!jwks.ok) {
    return await rejectUnauthenticatedMcpRequest({
      requestId,
      instance,
      log,
      logMessage: "MCP OAuth authentication failed",
      logContext: getMcpOAuthFailureDetails(jwks.error, "jwks_fetch"),
    });
  }

  try {
    // Renamed from `verifyAccessToken` in Better Auth 1.7 (ENG-2343). `hasAcceptedMcpAudience` below is
    // kept regardless of what upstream does with `verifyOptions.audience`: an earlier version of this
    // comment asserted that 1.7 stops passing it into its own `jwtVerify`, which could not be
    // substantiated — `verifyBearerToken` is re-exported through `better-auth/oauth2` and its body is not
    // readable in the published dist. So the reason to keep our own check is not a claim about upstream:
    // it is that "every `aud` resolves to a registered resource" and "this token is for ME" are different
    // questions, and only the second is the one a resource server must answer. Ours answers it.
    payload = await oauthResourceClient.getActions().verifyBearerToken(token, {
      verifyOptions: {
        audience: getMcpResourceUrl(),
        issuer: getAuthIssuerUrl(),
        // RFC 9068 §4: an access token must be typed `at+jwt`, and a resource server should refuse
        // one that is not. Enforceable only from 1.7 — 1.6 issued no `typ` header at all, so
        // requiring it before the upgrade would have rejected every token in circulation.
        //
        // Kept strict through the rolling deploy, deliberately. A 1.6-minted token (no `typ`) hitting a
        // 1.7 pod is rejected here — but this check is on the RESOURCE SERVER only, not on the refresh
        // path, and `20260812110001_eng_2343_backfill_oauth_resource_links` backfills
        // `oauthRefreshToken.resources` precisely so existing refresh tokens keep working. So a client
        // takes one 401, refreshes against the 1.7 authorization server, and retries with a typed token:
        // self-healing in a single round trip, which is the 401 handling every MCP client already
        // implements. Relaxing this to "absent is fine" would weaken a cross-JWT-confusion defence
        // permanently to smooth a window that closes on its own — the wrong trade in the PR whose whole
        // purpose is binding token audiences.
        typ: JWT_ACCESS_TOKEN_TYPE,
      },
      jwksUrl,
    });
  } catch (error) {
    return await rejectUnauthenticatedMcpRequest({
      requestId,
      instance,
      log,
      logMessage: "MCP OAuth authentication failed",
      logContext: getMcpOAuthFailureDetails(error, "token_verification"),
    });
  }

  if (!hasAcceptedMcpAudience(payload)) {
    // Logged distinctly — a token that verifies against our own issuer and JWKS but names a
    // different audience is a resource-confusion attempt, not the routine expired/garbage token the
    // catch above handles.
    return await rejectUnauthenticatedMcpRequest({
      requestId,
      instance,
      log,
      logMessage: "MCP OAuth token audience is not bound to this resource server",
      logContext: { clientId: getOAuthClientId(payload), audience: payload.aud },
    });
  }

  const authInfo = createOAuthMcpAuthInfo(payload, requestId);

  if (!authInfo) {
    return await rejectUnauthenticatedMcpRequest({
      requestId,
      instance,
      log,
      detail: "User OAuth access token required",
      logMessage: "MCP OAuth token has no user subject",
    });
  }

  const sessionAuthentication = authInfo.extra.formbricksAuthentication as Session;
  const standing = await getOAuthUserStanding(sessionAuthentication.user.id, authInfo.clientId);
  if (!standing.isActive) {
    return await rejectUnauthenticatedMcpRequest({
      requestId,
      instance,
      log,
      logMessage: "MCP OAuth token user is inactive",
      logContext: { clientId: authInfo.clientId },
    });
  }

  // ADR-0041: the grant is the connection's liveness check. Revoke deletes it with the consent, so a token
  // minted before the revoke is refused here on its next call rather than living out its 15 minutes. A
  // 401 like any dead token: the client refreshes, the refresh is refused for the same reason
  // (`requireOAuthConsentOnRefreshAfterHandler`), and it goes back through the consent screen.
  if (!standing.grant) {
    return await rejectUnauthenticatedMcpRequest({
      requestId,
      instance,
      log,
      logMessage: "MCP OAuth connection has no grant",
      logContext: { clientId: authInfo.clientId },
    });
  }

  // Not the grant the token was issued under: the connection it belonged to was revoked, then approved again.
  if (!isIssuedUnderGrant(payload, standing.grant)) {
    return await rejectUnauthenticatedMcpRequest({
      requestId,
      instance,
      log,
      logMessage: "MCP OAuth token predates its connection's grant",
      logContext: { clientId: authInfo.clientId },
    });
  }

  // Its organization & workspace access is enforced by `can()` for the whole request
  // (`handleAuthenticatedMcpRequest`, ADR-0042).
  const { id, access, permissions } = standing.grant;
  authInfo.extra.grant = { id, access, permissions };

  // ADR-0025: a Dashboard viewer's grant never reaches past `dashboards:read`, whatever the token
  // carries. Consent already narrows new grants; this bounds a token minted before the user became a
  // viewer, for the up-to-15 minutes it stays valid, and any grant a revocation missed. Trimming applies
  // to a user who is a viewer in every organization they belong to. A user who is a viewer in one
  // organization and holds another role elsewhere keeps their scopes: each operation still asks SpiceDB,
  // which refuses them everything but dashboard reads in the viewer organization.
  if (standing.isDashboardViewerOnly) {
    authInfo.scopes = trimScopesForDashboardViewer(authInfo.scopes);
    authInfo.extra.dashboardViewerOnly = true;
  }

  // Minimum grant required to authenticate against the MCP server at all: at least ONE *resource*
  // scope. Any single one is enough — a token granted only `feedbackRecords:read` is a legitimate
  // MCP client and must not be rejected here for lacking `surveys:read`. Which tools it can actually
  // call is enforced per-tool by guardMcpScopes at call time.
  //
  // Deliberately NOT MCP_CHALLENGE_SCOPE / MCP_PROTECTED_RESOURCE_SCOPES: those include
  // `offline_access`, and an any-of gate over that list would let a token holding *only*
  // `offline_access` — which grants no resource access at all — authenticate to the MCP server.
  // Same reason the insufficient_scope challenge below advertises only the resource scopes: RFC 6750
  // `scope` names the scopes *required* for the resource, and `offline_access` is not one of them.
  if (!hasAnyMcpScope(authInfo, MCP_RESOURCE_SCOPES)) {
    log.warn({ statusCode: 403, clientId: authInfo.clientId }, "MCP OAuth token missing every MCP scope");
    return {
      ok: false,
      requestId,
      response: withInsufficientScopeChallenge(
        problemForbidden(requestId, "OAuth token does not include the required MCP scope", instance),
        [...MCP_RESOURCE_SCOPES]
      ),
    };
  }

  try {
    // Per user, not per client: registration is free, so a per-client bucket would hand a user who
    // authorises N clients N times the budget (ENG-7314).
    await applyRateLimit(rateLimitConfigs.api.v3, `oauth:${sessionAuthentication.user.id}`);
  } catch (error) {
    log.warn(
      { error: loggableError(error), statusCode: 429, clientId: authInfo.clientId },
      "MCP OAuth rate limit exceeded"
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
    authInfo,
  };
}
