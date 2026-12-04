import "server-only";
import { APIError, type createAuthMiddleware } from "better-auth/api";

type AuthHookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

const VERIFY_PATHS: ReadonlySet<string> = new Set([
  "/two-factor/verify-totp",
  "/two-factor/verify-backup-code",
]);

/** The error an HTTP second-factor check that carries a session gets. */
export const TWO_FACTOR_VERIFY_SIGN_IN_ONLY_CODE = "TWO_FACTOR_VERIFY_SIGN_IN_ONLY";

/**
 * Over HTTP, Better Auth's `/two-factor/verify-totp` and `/two-factor/verify-backup-code` only answer a
 * sign-in challenge (ENG-1825). Called with a session they check the code against the signed-in user with
 * no attempt budget, no lockout and no audit: an unlimited code checker for anyone holding the session
 * cookie, which spends the owner's codes. On an unverified row `verify-totp` even turns 2FA on, with no
 * licence check, email or sign-out of other sessions, and the backup codes never shown. So an HTTP
 * request with a session is refused, whatever the row says.
 *
 * Nothing legitimate sends one. The login form carries the `two_factor` challenge cookie and no session:
 * Better Auth drops the session cookie when it asks for the second factor. The settings routes
 * (`/api/internal/users/me/two-factor/*`) call `auth.api.verifyTOTP` and `verifyBackupCode` in-process,
 * which carries no `request`, behind their own password check, rate limit and audit. A new in-process
 * caller with a session gets no such check from here, so it has to bring its own.
 *
 * A session is recognised by its signed cookie, not by looking it up: Better Auth turns a failed session
 * read into "no session", so a lookup would let the request through whenever the store hiccups. Sessions
 * only ever arrive as that cookie here (no bearer plugin), and the login form never carries one.
 */
export const refuseHttpVerifyWithSessionBeforeHandler = async (ctx: AuthHookContext): Promise<void> => {
  if (!VERIFY_PATHS.has(ctx.path) || !ctx.request) return;

  const sessionToken = await ctx.getSignedCookie(
    ctx.context.authCookies.sessionToken.name,
    ctx.context.secret
  );
  if (!sessionToken) return;

  throw new APIError("FORBIDDEN", {
    message: "Manage two-factor authentication in your account settings.",
    code: TWO_FACTOR_VERIFY_SIGN_IN_ONLY_CODE,
  });
};
