import "server-only";

/**
 * Observability parity for the Better Auth cutover (ENG-1054) — re-expresses the audit + Sentry
 * emission the NextAuth `[...nextauth]` route did (its `events.signIn` audit + `Sentry.captureException`)
 * as Better Auth config, so the security audit trail and error reporting survive the flip. The
 * success-path `signedIn` audit below is LIVE now that the handler is mounted; the failure-path audit
 * is `auditFailedAuthAfter` (wired into `hooks.after`).
 *
 * Mechanism note: a wrong-password sign-in is a HANDLED failure — Better Auth converts it to an
 * `APIError` *response* (surfaced on `ctx.context.returned`), not an unexpected throw — so it does NOT
 * reach `onAPIError.onError` (that fires only for unexpected/internal errors). The failure audit
 * therefore lives in `hooks.after`, where both the request and the returned error are available.
 */

export {
  auditFailedAuthAfter,
  getSignInAuthMethod,
  isNewSignIn,
  recordCompletedSignIn,
  signInAuditPlugin,
} from "./better-auth-sign-in-audit";
export {
  auditPasswordReset,
  auditSignOutOnSessionDelete,
  auditVerificationSessionWithheld,
} from "./better-auth-user-audit";
export { betterAuthLogger, redactEmailsInLogMessage } from "./better-auth-logger";
export { recordSsoCallbackOutcome, recordSsoCallbackThrow } from "./sso-callback-outcome";
