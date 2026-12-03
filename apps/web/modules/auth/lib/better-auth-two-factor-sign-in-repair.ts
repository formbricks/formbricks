import "server-only";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { acquireTwoFactorOperationLock } from "@/app/api/internal/users/me/two-factor/lib/operation-lock";
import { settleFailedConfirmation } from "@/app/api/internal/users/me/two-factor/lib/two-factor-row";
import { loggableError } from "@/lib/utils/loggable-error";
import type { AuthHookContext } from "@/modules/ee/sso/lib/better-auth-hooks";

const PASSWORD_SIGN_IN_PATH = "/sign-in/email";

/**
 * The state a failed confirmation leaves: 2FA on over a pending row (a user has at most one). Sign-in can't
 * use that account in any way: Better Auth refuses a pending row, and the verify hook copies an old setup
 * from the `User` columns only when there is no row at all, so old columns left beside it are dead too. An
 * account with a verified row, or with only an old setup, has a factor and goes on to the challenge. One
 * indexed read per sign-in of a 2FA user.
 */
const isStuckTurnOn = async (userId: string): Promise<boolean> => {
  const account = await prisma.user.findUnique({
    where: { id: userId },
    select: { twoFactor: { select: { verified: true } } },
  });
  return account?.twoFactor?.verified === false;
};

/**
 * Turns 2FA back off at a password sign-in when it was left on over a pending row (ENG-7727).
 *
 * That state is a confirmation that failed partway: Better Auth turned the flag on and replaced the
 * session, then failed before it marked the row verified, and the undo failed too. Sign-in refuses a
 * pending row, and the session that the settings routes would repair it from (`requireTwoFactorUser`)
 * is gone, so nothing else can reach the account. The setup was never confirmed and its backup codes
 * were never shown, so turning it off is the same undo the confirmation would have run.
 *
 * Root `hooks.after` run before the plugins', so this runs before the twoFactor plugin turns the sign-in
 * into a challenge, and only once the password has passed (`newSession` is set). Clearing the flag on
 * `newSession.user` lets the plugin's hook let the sign-in through. It runs under the user's operation
 * lock, so a confirmation still in flight from another session isn't undone. If the lock or the repair
 * fails, the sign-in goes on as before, to the challenge that refuses it, and the next sign-in tries
 * again: it fails closed, like the challenge. The row and the step its last code claimed are kept, so
 * that code can't be replayed to confirm the setup again. The session cache keeps the old flag until it
 * expires; nothing reads 2FA state from it.
 */
export const repairStuckTwoFactorAfterHandler = async (ctx: AuthHookContext): Promise<void> => {
  if (ctx.path !== PASSWORD_SIGN_IN_PATH) return;
  const user = ctx.context.newSession?.user;
  if (!user?.twoFactorEnabled) return;

  try {
    if (!(await isStuckTurnOn(user.id))) return;
    await repairUnderLock(user);
  } catch (error) {
    logger.error(
      { ...loggableError(error), userId: user.id },
      "Stuck two-factor turn-on couldn't be repaired at sign-in"
    );
  }
};

/** The undo, under the user's operation lock; a busy or unavailable lock leaves the state as it is. */
const repairUnderLock = async (user: { id: string; twoFactorEnabled?: boolean | null }): Promise<void> => {
  const lock = await acquireTwoFactorOperationLock(user.id);
  if (lock.status !== "acquired") {
    logger.warn({ userId: user.id, lock: lock.status }, "Stuck two-factor turn-on not repaired at sign-in");
    return;
  }
  try {
    if ((await settleFailedConfirmation(user.id)) === "undone") {
      user.twoFactorEnabled = false;
      logger.warn({ userId: user.id }, "Two-factor was on with only a pending setup; turned off at sign-in");
      return;
    }
    // Nothing to undo here: an overlapping sign-in may have undone it first, or a confirmation finished. The
    // session's user was read before the lock, so take the flag as it is now, under the lock, for the plugin
    // to decide on the challenge.
    const current = await prisma.user.findUnique({
      where: { id: user.id },
      select: { twoFactorEnabled: true },
    });
    if (current) user.twoFactorEnabled = current.twoFactorEnabled;
  } finally {
    await lock.release();
  }
};
