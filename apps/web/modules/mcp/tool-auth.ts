import "server-only";
import type { AuthInfo } from "@modelcontextprotocol/server";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import type { TMcpToolContext } from "./auth-types";

/**
 * The single place that knows where the SDK puts verified auth on the handler context. Every tool goes
 * through this rather than reaching into `ctx.http?.authInfo` itself, so a future SDK or adapter change
 * to the context shape is one edit here instead of one per tool (the v1 -> v2 move was exactly that).
 */
export function getMcpToolAuthInfo(ctx: TMcpToolContext): AuthInfo | undefined {
  return ctx.http?.authInfo;
}

export function getMcpAuthentication(authInfo?: AuthInfo): TV3Authentication {
  const authentication = authInfo?.extra?.formbricksAuthentication;
  if (!authentication || typeof authentication !== "object") {
    return null;
  }

  return authentication as TV3Authentication;
}

export function getMcpRequestId(authInfo?: AuthInfo): string {
  const requestId = authInfo?.extra?.requestId;
  return typeof requestId === "string" && requestId.length > 0 ? requestId : crypto.randomUUID();
}

export function hasMcpScopes(authInfo: AuthInfo | undefined, requiredScopes: string[]): boolean {
  const scopes = authInfo?.scopes ?? [];
  return requiredScopes.every((scope) => scopes.includes(scope));
}

/** True for an OAuth token whose user holds only the Dashboard viewer role (set at authentication). */
export function isMcpDashboardViewerOnly(authInfo: AuthInfo | undefined): boolean {
  return authInfo?.extra?.dashboardViewerOnly === true;
}

/** True when the caller holds at least one of `allowedScopes` (any-of, unlike `hasMcpScopes`). */
export function hasAnyMcpScope(authInfo: AuthInfo | undefined, allowedScopes: readonly string[]): boolean {
  const scopes = authInfo?.scopes ?? [];
  return allowedScopes.some((scope) => scopes.includes(scope));
}
