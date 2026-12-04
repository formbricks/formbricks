import "server-only";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { acquireTwoFactorOperationLock } from "@/app/api/internal/users/me/two-factor/lib/operation-lock";
import { settleFailedConfirmation } from "@/app/api/internal/users/me/two-factor/lib/two-factor-row";
import { loggableError } from "@/lib/utils/loggable-error";
import type { AuthHookContext } from "@/modules/ee/sso/lib/better-auth-hooks";

const PASSWORD_SIGN_IN_PATH = "/sign-in/email";

/**
 * The user's 2FA flag as committed now, the state of their `TwoFactor` row (a user has at most one), and
 * whether the old `User` columns hold a setup. One indexed read per password sign-in.
 */
const readTwoFactorState = (userId: string) =>
  prisma.user.findUnique({
    where: { id: userId },
    select: {
      twoFactorEnabled: true,
      twoFactorSecret: true,
      backupCodes: true,
      twoFactor: { select: { verified: true } },
    },
  });

/**
 * The states a failed confirmation leaves: no factor to present, as a pending row, or no row when an SSO
 * recovery removed the setup while Better Auth confirmed it, with no old-column setup either. Confirmation
 * clears abandoned old columns before it turns 2FA on (`clearAbandonedOldSetup`), so old columns beside a
 * pending row with 2FA on are a setup made on 6.2 after that pending setup was started, during a mixed
 * rollout. Sign-in can't use it either, since the verify hook copies old columns only when there is no
 * row, but it is a factor the owner set up: the account fails closed, at the challenge, and the reset
 * recipe recovers it, rather than signing in on the password alone.
 */
const isStuckTurnOn = (account: NonNullable<Awaited<ReturnType<typeof readTwoFactorState>>>): boolean =>
  account.twoFactor?.verified !== true && account.twoFactorSecret === null && account.backupCodes === null;

/**
 * Settles a password sign-in's 2FA state before the twoFactor plugin decides on the challenge (ENG-7727).
 * Root `hooks.after` run before the plugins', so this runs before the plugin's after hook, and only once
 * the password has passed (`newSession` is set). It does two things:
 *
 * - **A turn-on that committed during the sign-in gets its challenge.** Better Auth read the user before
 *   it checked the password, so a confirmation committed since then left the flag off on `newSession.user`,
 *   and the plugin would let the sign-in through without a second factor. The flag is read again here and
 *   raised when it is on now. When it is still off, the turn-on hasn't committed, so the session row, which
 *   exists by now, is older than the change: the change's sign-out of the other sessions ends it, since it
 *   runs after the commit and takes no cutoff. Its retry, when that sign-out fails, ends the sessions
 *   created by the change's time, which holds while replica clocks agree within a sign-in.
 * - **A stuck turn-on is undone.** 2FA left on over a pending row is a confirmation that failed partway:
 *   Better Auth turned the flag on and replaced the session, then failed before it marked the row verified,
 *   and the undo failed too. 2FA left on with no row and no setup from before 6.3 is one whose setup an SSO
 *   recovery removed meanwhile. Sign-in can't use that account in any way: Better Auth refuses a pending row.
 *   The session that the settings routes would repair it from
 *   (`requireTwoFactorUser`) is gone. The setup was never confirmed and its backup codes were never shown,
 *   so turning it off is the same undo the confirmation would have run. Clearing the flag on
 *   `newSession.user` lets the plugin's hook let the sign-in through.
 *
 * When the read fails, whether 2FA turned on is unknown, so the sign-in fails closed: the flag is raised,
 * and the plugin deletes the password-only session and asks for the second factor. An account without 2FA
 * can't pass that challenge and signs in again once the database answers; one with 2FA signs in with it.
 *
 * The undo runs under the user's operation lock, so a confirmation still in flight from another session
 * isn't undone. If the lock or the undo fails, the flag stays on and the next sign-in tries again; a stuck
 * account fails closed, at the challenge that refuses it. The row and the step its last code claimed are
 * kept, so that code can't be replayed to confirm the setup again. The session cache keeps the old flag
 * until it expires; nothing reads 2FA state from it.
 */
export const repairStuckTwoFactorAfterHandler = async (ctx: AuthHookContext): Promise<void> => {
  if (ctx.path !== PASSWORD_SIGN_IN_PATH) return;
  const user = ctx.context.newSession?.user;
  if (!user) return;

  let account: Awaited<ReturnType<typeof readTwoFactorState>>;
  try {
    account = await readTwoFactorState(user.id);
  } catch (error) {
    user.twoFactorEnabled = true;
    logger.error(
      { ...loggableError(error), userId: user.id },
      "Two-factor state couldn't be read at sign-in; asking for the second factor"
    );
    return;
  }
  if (!account) return;
  // Only ever raised here: lowering it is the undo's, under the lock.
  if (account.twoFactorEnabled) user.twoFactorEnabled = true;
  if (!user.twoFactorEnabled || !isStuckTurnOn(account)) return;

  try {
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
      logger.warn({ userId: user.id }, "Two-factor was on with no confirmed setup; turned off at sign-in");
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
