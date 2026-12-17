import "server-only";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, isAPIError } from "better-auth/api";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/lib/utils/loggable-error";
import { queueAuditEventBackground } from "@/modules/ee/audit-logs/lib/handler";
import { UNKNOWN_DATA } from "@/modules/ee/audit-logs/types/audit-log";
import type { AuthHookContext } from "@/modules/ee/sso/lib/better-auth-hooks";
import { PASSWORD_SIGN_IN_PATH } from "./better-auth-paths";
import { finalizeSuccessfulSignIn } from "./sign-in-tracking";
import { logAuthAttempt, shouldLogAuthFailure } from "./utils";

/**
 * Map a Better Auth endpoint path to the audit `authMethod`, or `null` when the path is NOT a sign-in
 * completion. A session is also set on non-sign-in re-issues (`/two-factor/disable`,
 * `/change-password` with revokeOtherSessions, a session refresh), so we allow-list the genuine
 * sign-in entry points and skip the rest, matching NextAuth's `events.signIn`
 * (sign-in only). This allow-list MUST grow if a new session-creating sign-in plugin is enabled
 * (magic-link, passkey, email-otp, one-time-token), otherwise those sign-ins won't be audited.
 */
export const getSignInAuthMethod = (path: string | undefined): string | null => {
  if (!path) return null;
  // /callback/:id covers both built-in social and, since Better Auth 1.7 (ENG-2343), genericOAuth/SAML
  // too — they share the social-provider route now instead of the old /oauth2/callback/:providerId.
  // This is the INTERNAL endpoint path, which is why it is not the pinned public callback URL: the URL
  // customers register stays /api/auth/oauth2/callback/{providerId}, and legacy-sso-callback.ts maps it
  // onto this route before Better Auth sees it. Do not "restore" /oauth2/ here.
  if (path.includes("/callback/")) return "sso";
  if (path === PASSWORD_SIGN_IN_PATH) return "password";
  // Google's ID-token sign-in creates a session on this path; its redirect branch creates none, and a
  // request that ends without a session records nothing (`signInAuditPlugin`).
  if (path === "/sign-in/social") return "sso";
  // A session created on the verification endpoint belongs to a credential/email-password account, so
  // audit it as "password". Since ENG-2562 the session is minted by `verificationAutoSignInAfterHandler`
  // rather than by `autoSignInAfterVerification` (now off), and only for the browser that signed up —
  // but it still arrives here with this path, so the signedIn trail is unchanged. A withheld
  // verification creates no session and so produces no event here; it is recorded separately by
  // `auditVerificationSessionWithheld`. Idempotent replays of an already-verified token create no
  // session either, so this fires once, on the genuine first verify.
  if (path === "/verify-email") return "password";
  // The 2FA challenge completes the credentials sign-in → "password" (matches NextAuth). The same
  // endpoints also finish turning 2FA on for a signed-in user, which is no sign-in: `isNewSignIn` tells
  // them apart. Deliberately NOT /two-factor/verify-otp (no OTP sender is configured) nor
  // /two-factor/disable|enable.
  if (path === "/two-factor/verify-totp" || path === "/two-factor/verify-backup-code") return "password";
  // The SSO-recovery magic-link sign-in also creates a session (verify-before-link), so audit it as
  // "sso" — the unified signedIn trail should capture every sign-in.
  if (path === "/sso-recovery/sign-in") return "sso";
  return null;
};

/** The session a request ended with (`ctx.context.newSession`): the parts a sign-in record needs. */
type TCompletedSession = { session: { id: string; token: string }; user: { id: string; email: string } };

/**
 * Whether the session a request ended with is a sign-in, rather than one the user already had:
 * - `incomingToken`, the signed session cookie the request arrived with: reading the session on any
 *   allow-listed path renews it once it is `updateAge` old, which re-sets that same token as
 *   `newSession`. Only with `SESSION_MAX_AGE` above a day, but then a refresh is no sign-in.
 * - `priorSession`, the session the two-factor verify endpoints found first (`verifyTwoFactor`): with
 *   one, the request is a signed-in user turning 2FA on, which swaps that session for a new one. A
 *   sign-in challenge arrives without a session (the password step's was withdrawn).
 */
export const isNewSignIn = ({
  path,
  newSession,
  incomingToken,
  priorSession,
}: {
  path: string | undefined;
  newSession: TCompletedSession;
  incomingToken: string | null;
  priorSession: { session: { id: string } } | null;
}): boolean => {
  if (incomingToken !== null && newSession.session.token === incomingToken) return false;
  const isTwoFactorVerify = path?.startsWith("/two-factor/verify-") ?? false;
  return !(isTwoFactorVerify && priorSession !== null && priorSession.session.id !== newSession.session.id);
};

/**
 * Record a completed sign-in: the `signedIn` success audit (parity with the NextAuth route's
 * `events.signIn`), then `lastLoginAt` and the `user_signed_in` analytics event
 * (`finalizeSuccessfulSignIn`). `path` must be a sign-in completion (see getSignInAuthMethod), so a
 * session re-issue is not a sign-in; `newSession` is null when the request ended without one — a wrong
 * password, or a password whose second factor is still pending — and then nothing happened to record.
 * Failures create no session, so they're audited separately by `auditFailedAuthAfter` below.
 *
 * Never throws: recording must not fail a sign-in that otherwise succeeded.
 */
export const recordCompletedSignIn = async (
  path: string | undefined,
  newSession: Pick<TCompletedSession, "user"> | null
): Promise<void> => {
  const authMethod = getSignInAuthMethod(path);
  if (!authMethod || !newSession) return;
  const { id: userId, email } = newSession.user;

  try {
    await queueAuditEventBackground({
      action: "signedIn",
      targetType: "user",
      userId,
      targetId: userId,
      organizationId: UNKNOWN_DATA,
      status: "success",
      userType: "user",
      newObject: { authMethod, sessionStrategy: "database" },
    });
  } catch (error) {
    // Auditing must never block a sign-in (parity with the route's try/catch around emission).
    logger
      .withContext({ source: "better-auth" })
      .error(loggableError(error), "Failed to queue signedIn audit event");
  }

  try {
    await finalizeSuccessfulSignIn({ userId, email, provider: authMethod });
  } catch (error) {
    logger
      .withContext({ source: "better-auth" })
      .error(loggableError(error), "Failed to record successful sign-in (lastLoginAt / analytics)");
  }
};

/**
 * `recordCompletedSignIn` as a plugin, for auth.ts's plugin list, after `twoFactor()` (ENG-3271).
 *
 * Not `databaseHooks.session.create`: for a user with two-factor authentication, a correct password
 * alone creates a session, which the two-factor plugin's after hook then deletes (setting `newSession`
 * back to null) until the second factor is verified. Recording on session creation audited that
 * password step as a completed sign-in and moved `lastLoginAt`, even when no second factor ever came;
 * the challenge then recorded the sign-in a second time. Better Auth runs `hooks.after` first and the
 * plugins' after hooks in list order — on past an earlier hook's `APIError` (a redirect), while any
 * other error fails the request before a session cookie is sent — so a plugin after `twoFactor()`
 * sees the session each request really ended with, including the verify-email session that
 * `hooks.after` mints and an SSO callback that ends in a redirect. `isNewSignIn` then sets aside a
 * session the user already had.
 */
export const signInAuditPlugin = {
  id: "formbricks-sign-in-audit",
  hooks: {
    after: [
      {
        matcher: (ctx: { path?: string }) => getSignInAuthMethod(ctx.path) !== null,
        handler: createAuthMiddleware(async (ctx) => {
          const { newSession, session: priorSession, authCookies, secret } = ctx.context;
          if (!newSession) return;
          const incomingToken = await ctx.getSignedCookie(authCookies.sessionToken.name, secret);
          const isSignIn = isNewSignIn({
            path: ctx.path,
            newSession,
            // eslint-disable-next-line typescript/prefer-nullish-coalescing -- getSignedCookie returns false for a cookie whose signature fails
            incomingToken: incomingToken || null,
            priorSession,
          });
          if (isSignIn) await recordCompletedSignIn(ctx.path, newSession);
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;

/**
 * Failed-login audit (parity with NextAuth's credentials `authorize` → `logAuthAttempt`), emitted from
 * `hooks.after` because a rejected sign-in is a handled `APIError` *response*, not a thrown error (see
 * the header note — it never reaches `onAPIError.onError`). Reusing `logAuthAttempt` +
 * `shouldLogAuthFailure` preserves full parity: the email is hashed (never stored raw), brute-force
 * attempts are rate-limited (fail-closed when Redis is down), and the failure is mirrored to Sentry in
 * production.
 *
 * Scope: the credential password sign-in (`/sign-in/email`). A failed 2FA challenge
 * (`/two-factor/verify-*`) identifies the user via the two-factor cookie rather than the request body,
 * so it is audited by `auditTwoFactorFailureAfterHandler` (better-auth-two-factor-verify.ts); SSO
 * sign-in failures are redirects (not `APIError`s) and never reach this branch. Composed with `ssoRecoveryAfter` at the single `hooks.after` slot in auth.ts.
 */
export const auditFailedAuthAfter = async (ctx: AuthHookContext): Promise<void> => {
  if (ctx.path !== PASSWORD_SIGN_IN_PATH) return;

  // A completed sign-in (success) is recorded by signInAuditPlugin; only a returned APIError here
  // represents a rejected attempt.
  const returned = (ctx.context as { returned?: unknown }).returned;
  if (!isAPIError(returned)) return;

  const body = ctx.body as { email?: unknown } | undefined;
  const email = typeof body?.email === "string" ? body.email : undefined;
  if (!email) return;

  // Throttle audit volume under brute force (fail-closed on Redis outage), matching the NextAuth path.
  if (!(await shouldLogAuthFailure(email))) return;

  const code = (returned.body as { code?: unknown } | undefined)?.code;
  const failureReason = (typeof code === "string" ? code : String(returned.status)).toLowerCase();
  logAuthAttempt(failureReason, "credentials", "password", UNKNOWN_DATA, email);
};
