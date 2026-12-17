import "server-only";
import type { createAuthMiddleware } from "better-auth/api";
import { logger } from "@formbricks/logger";
import { PASSWORD_RESET_PATH, recordPostCommit } from "./post-commit-outcome";

/** A root hook's context; declared here rather than imported from `modules/ee/sso` (OSS code). */
type AuthHookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/** The endpoint context a Better Auth database hook receives (null outside a request). */
type DatabaseHookContext = { path?: string; context?: object } | null | undefined;

/**
 * The user a `/reset-password` request is for, keyed by the request's auth context: Better Auth hands the
 * same object to the root `hooks.before` and to the database hooks of one request, and it is dropped with
 * the request. The account update the reset writes reports only a row count, not whose row it was.
 */
const resetUserIds = new WeakMap<object, string>();

/** Requests whose follow-ups already ran, so a second account write in one request can't repeat them. */
const followedUp = new WeakSet<object>();

/**
 * Root `hooks.before` on `/reset-password`: remember whose password the request resets, read from the same
 * verification record Better Auth reads next. An unknown or expired token writes nothing (Better Auth
 * refuses it), so whatever is recorded for it is never used.
 *
 * A failed read fails the request (fail closed): if the store recovered before Better Auth's own read, the
 * reset would commit with no user recorded and its follow-ups, the grant revocation first, would be
 * skipped. Nothing is consumed yet at this point, so the user can simply retry.
 */
export const rememberPasswordResetUserBeforeHandler = async (ctx: AuthHookContext): Promise<void> => {
  if (ctx.path !== PASSWORD_RESET_PATH) return;

  const body = ctx.body as { token?: unknown } | undefined;
  const query = ctx.query as { token?: unknown } | undefined;
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty token in the body falls back to the query's
  const token = body?.token || query?.token;
  if (typeof token !== "string" || !token) return;

  // Expiry is left to Better Auth: recording a user costs nothing when no write follows.
  const verification = await ctx.context.internalAdapter.findVerificationValue(`reset-password:${token}`);
  if (verification) resetUserIds.set(ctx.context, verification.value);
};

/**
 * The work that follows a committed password reset (ENG-7364 grant revocation, the notification email,
 * the audit event), run from Better Auth's after-commit database hooks on the credential account instead
 * of `emailAndPassword.onPasswordReset`.
 *
 * Why not the callback: since Better Auth 1.7.28 the session-cache cleanup that follows the reset's commit
 * throws when Redis fails (better-auth#12806, #12858), and the endpoint then never reaches
 * `onPasswordReset`. The password is already changed and the session rows are gone, but the attacker's
 * OAuth grants would survive. After-commit hooks run from the same queue as that cleanup, and a failed
 * cleanup (queued with its own error handler) doesn't skip them, so this runs on both paths, and only
 * here, so exactly once.
 */
export const createPasswordResetFollowUpHook =
  (runFollowUps: (userId: string) => Promise<void>) =>
  async (account: unknown, context: DatabaseHookContext): Promise<void> => {
    // Any account write on `/reset-password` counts as the committed reset, even an update that changed no
    // row (`updateManyWithHooks` runs `update.after` regardless). That holds because Better Auth's
    // `resetCredentialPassword` consumes the token first and updates the account only after
    // `findCredentialAccount` found it, with the same filter (`userId`, `providerId`, `accountId`), so only a
    // delete landing between the two can leave the update with no row. A new account write on this path
    // would have to keep that true.
    if (context?.path !== PASSWORD_RESET_PATH || !context.context) return;
    if (followedUp.has(context.context)) return;

    // `account.create.after` (a reset that creates the credential row) carries the row; the password
    // update (`updateMany`) carries only a count, so its user comes from the before hook.
    const created = account as { userId?: unknown; providerId?: unknown } | null;
    const userId =
      resetUserIds.get(context.context) ??
      (created?.providerId === "credential" && typeof created.userId === "string" ? created.userId : null);
    if (!userId) {
      logger.error("Password reset committed for a user this request didn't record; follow-ups skipped");
      return;
    }

    followedUp.add(context.context);
    resetUserIds.delete(context.context);
    // Tells the reset route the password changed, even if Better Auth then fails the request.
    recordPostCommit({ kind: "password-reset", userId });
    await runFollowUps(userId);
  };
