import type { Session, TAuthenticationApiKey } from "@formbricks/types/auth";

/** Authenticated caller shapes whose budgets are keyed on an API key id or user id. */
export type TRateLimitPrincipal =
  | Pick<TAuthenticationApiKey, "apiKeyId">
  | Pick<Session, "user">
  | { userId: string };

/**
 * The identifier every API surface charges the same caller's budget to: the API key id, otherwise the
 * user id. One definition so the v3 wrapper, operation budgets and gateway auth share a bucket.
 */
export function getRateLimitPrincipal(principal: TRateLimitPrincipal): string;
export function getRateLimitPrincipal(principal: TRateLimitPrincipal | null): string | null;
export function getRateLimitPrincipal(principal: TRateLimitPrincipal | null): string | null {
  if (!principal) {
    return null;
  }

  if ("apiKeyId" in principal) {
    return principal.apiKeyId;
  }

  if ("userId" in principal) {
    return principal.userId;
  }

  return principal.user.id;
}
