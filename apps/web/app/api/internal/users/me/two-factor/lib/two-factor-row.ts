import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/lib/utils/loggable-error";

/**
 * The writes below are ours, not Better Auth's, and each decides from two rows, the user's 2FA flag and the
 * `TwoFactor` row, so each takes the user's row first. A start-over, a confirmation and the end of a removal
 * for the same user then run one after the other, and the statements after the lock read what the others
 * committed. `FOR NO KEY UPDATE` is enough for that (none of them changes the key) and, unlike `FOR UPDATE`,
 * doesn't block a session insert's `FOR KEY SHARE` on the same row.
 *
 * Better Auth's own writes don't take this row lock. Whole operations, Better Auth's writes included, are
 * serialized one level up by the per-user Redis lock (`withTwoFactorOperationLock`, ENG-7727), which refuses
 * every change while Redis is down; this row lock still orders our writes against a session insert or any
 * other writer of the `User` row.
 *
 * `lockUser` is exported so the integration tests hold the same lock as a competing helper.
 */
export const lockUser = (tx: Prisma.TransactionClient, userId: string) =>
  tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${userId} FOR NO KEY UPDATE`;

/** The user, while no verified `TwoFactor` row backs a 2FA flag. */
const withoutVerifiedRow = (userId: string) => ({
  id: userId,
  NOT: { twoFactor: { is: { verified: true } } },
});

/**
 * Turns the 2FA flag off while no factor is left to present: no verified row (a pending one, or none) and no
 * setup from before 6.3, so no code could pass sign-in's challenge. A pre-6.3 account has 2FA on with no row
 * but its old columns, and stays on: lowering the flag over a live 6.2 factor would let a session, or a
 * password at sign-in, turn off a second factor nobody presented. No row and no old setup is a turn-on whose
 * setup was removed under it, such as by an SSO recovery while Better Auth confirmed it. Run under the user's
 * lock; says whether it turned the flag off.
 */
const turnOffWithoutFactor = async (tx: Prisma.TransactionClient, userId: string): Promise<boolean> => {
  const { count } = await tx.user.updateMany({
    where: {
      ...withoutVerifiedRow(userId),
      twoFactorEnabled: true,
      twoFactorSecret: null,
      backupCodes: null,
    },
    data: { twoFactorEnabled: false },
  });
  return count > 0;
};

/**
 * Deletes a verified row while 2FA is off, and says whether there was one. Sign-in ignores such a row,
 * since it reads `User.twoFactorEnabled`, but Better Auth's enable refuses to replace it, so the user could
 * never set 2FA up again and would be told it is already on. It is left by a 5.2 turn-off that cleared only
 * the `User` columns, or by a confirmation whose flag write failed. A confirmation in progress is never
 * taken for one: Better Auth sets the flag before it marks the row verified, and when its stale session
 * snapshot makes it skip the flag, `turnOnForSignIn` sets it under the same lock.
 */
export const clearInertTwoFactorRow = (userId: string): Promise<boolean> =>
  prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);
    const { count } = await tx.twoFactor.deleteMany({
      where: { userId, verified: true, user: { twoFactorEnabled: false } },
    });
    return count > 0;
  });

/**
 * Clears the setup columns from before 6.3 while 2FA is off, before a new setup is confirmed. A 6.2 setup
 * that was started and never finished, or a removal whose cleanup failed, leaves them set with the flag off,
 * where nothing reads them. Once a confirmation turns the flag on they would look like a live old setup:
 * the verify-hook fallback could copy them back, and the sign-in repair would take the account for one with
 * a factor. Under the user's lock, and only while the flag is off, so an active old setup is never touched.
 */
export const clearAbandonedOldSetup = (userId: string): Promise<void> =>
  prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);
    await tx.user.updateMany({
      where: {
        id: userId,
        twoFactorEnabled: false,
        OR: [{ twoFactorSecret: { not: null } }, { backupCodes: { not: null } }],
      },
      data: { twoFactorSecret: null, backupCodes: null },
    });
  });

/** Where a confirmation stands once Better Auth has verified the row: see `turnOnForSignIn`. */
export type TTurnOnOutcome = "on" | "pending" | "missing";

/**
 * Sets `User.twoFactorEnabled` once Better Auth has verified the row, and says where the setup stands: `on`
 * (sign-in now asks for the second factor), `pending` (the setup is back to pending and the next code
 * confirms it) or `missing` (the row is gone, such as one an SSO recovery removed; only a new setup can
 * turn 2FA on). Better Auth sets the flag only when the session's snapshot of the user says it is
 * off; a snapshot older than a change made outside Better Auth says on, and the row would be verified
 * while sign-in still skipped the second factor. Old setup columns from before 6.3 are cleared in the same
 * write, so the verify-hook fallback can never copy an abandoned secret back.
 *
 * The flag is set only while the verified row exists, under the user's lock, so a start-over can't leave
 * 2FA on with nothing to check a code against. When the write fails and the flag is still off, the row
 * goes back to pending and the next code confirms it again. If that fails too, the verified row stays with
 * 2FA off, and starting over clears it (`clearInertTwoFactorRow`).
 *
 * When even that re-read fails (the database gone for both), whether Better Auth set the flag is unknown:
 * this answers `null`, logged by user id. Nothing is left that locks the user out either way: off, the row
 * is inert and starting over clears it; on, the authenticator just confirmed signs in.
 */
export const turnOnForSignIn = async (userId: string): Promise<TTurnOnOutcome | null> => {
  try {
    return await prisma.$transaction(async (tx): Promise<TTurnOnOutcome> => {
      await lockUser(tx, userId);
      const { count } = await tx.user.updateMany({
        where: { id: userId, twoFactor: { is: { verified: true } } },
        data: { twoFactorEnabled: true, twoFactorSecret: null, backupCodes: null },
      });
      if (count > 0) return "on";
      // No verified row any more. Read under the same lock, so the answer says whether a code can still
      // confirm the setup. With no row at all, a flag Better Auth set over it goes back off.
      const row = await tx.twoFactor.findUnique({ where: { userId }, select: { verified: true } });
      if (row) return "pending";
      await turnOffWithoutFactor(tx, userId);
      return "missing";
    });
  } catch (error) {
    logger.error({ ...loggableError(error), userId }, "2FA confirmed but User.twoFactorEnabled not set");
  }
  try {
    return await settleFailedTurnOn(userId);
  } catch (error) {
    logger.error(
      { ...loggableError(error), userId },
      "2FA confirmed, but whether User.twoFactorEnabled is set couldn't be read"
    );
    return null;
  }
};

/**
 * After `turnOnForSignIn`'s write failed: says whether 2FA is on anyway (Better Auth or another
 * confirmation set the flag), and otherwise puts the verified row back to pending, or says the row is
 * gone. It keeps the step the code claimed, so that code can't confirm the setup a second time; the next
 * one can. When 2FA is on, it also clears the old
 * setup columns the failed write would have, best effort: 2FA is on either way, so a failure here must not
 * stop the sign-out and the mail that follow. Both under the user's lock: a flag
 * write, Better Auth's included, waits on it, so the row is never reset under a flag that just turned on.
 * Exported for its integration test.
 */
export const settleFailedTurnOn = async (userId: string): Promise<TTurnOnOutcome> => {
  const outcome = await prisma.$transaction(async (tx): Promise<TTurnOnOutcome> => {
    await lockUser(tx, userId);
    const row = await tx.twoFactor.findUnique({ where: { userId }, select: { verified: true } });
    // The row is gone: a flag Better Auth set over it, with nothing left to check a code against, goes back off.
    if (!row && (await turnOffWithoutFactor(tx, userId))) return "missing";
    const user = await tx.user.findUnique({ where: { id: userId }, select: { twoFactorEnabled: true } });
    if (user?.twoFactorEnabled) return "on";
    if (!row) return "missing";
    await tx.twoFactor.updateMany({
      where: { userId, verified: true },
      data: { verified: false },
    });
    return "pending";
  });
  if (outcome === "on") await clearOldSetupColumns(userId);
  return outcome;
};

/** Clears the setup columns from before 6.3 while a verified row exists, logging a failure. */
const clearOldSetupColumns = async (userId: string): Promise<void> => {
  try {
    await prisma.user.updateMany({
      where: { id: userId, twoFactor: { is: { verified: true } } },
      data: { twoFactorSecret: null, backupCodes: null },
    });
  } catch (error) {
    logger.error(
      { ...loggableError(error), userId },
      "2FA is on, but its old setup columns were not cleared"
    );
  }
};

/**
 * Ends a removal after Better Auth's disable, which turns the flag off and then deletes the row in two
 * statements. A confirmation that lands between them sets the flag again for a row that is about to go,
 * which would leave 2FA on with nothing to check a code against. Under the user's lock this turns the flag
 * back off unless a verified row is there, and clears the old setup columns from before 6.3 (with the flag off,
 * even beside a verified row a failed delete left). The operation
 * lock keeps confirmations out of a removal, so that ordering needs a holder that outlived the lock's TTL;
 * the repair stays as the backstop.
 */
export const finishTwoFactorRemoval = (userId: string): Promise<void> =>
  prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);
    // The flag already off covers a verified row whose delete failed (`settleFailedRemoval`): it is inert, and
    // the old columns must not outlive the removal beside it.
    await tx.user.updateMany({
      where: { OR: [withoutVerifiedRow(userId), { id: userId, twoFactorEnabled: false }] },
      data: { twoFactorEnabled: false, twoFactorSecret: null, backupCodes: null },
    });
  });

/**
 * After Better Auth's `disableTwoFactor` threw something it doesn't answer with, says whether the removal
 * took effect. Its writes aren't atomic: it turns the flag off, deletes the row, then replaces the session.
 * The removal only runs while 2FA is on, and the operation lock keeps every other change out, so the flag
 * off now means its first write committed: 2FA is off, and the caller finishes the removal (cleanup,
 * sign-out, mail) instead of leaving it half done with no retry possible, since a second removal would
 * answer that 2FA is off.
 *
 * The row Better Auth didn't get to is deleted here. When that fails too, 2FA is still off and the removal
 * still finishes: a verified row under a flag that is off is inert (sign-in reads the flag), and the next
 * setup clears it (`clearInertTwoFactorRow`). `false` when the flag is still on, and `null` when it can't be
 * read (logged); nothing is changed then.
 */
export const settleFailedRemoval = async (userId: string): Promise<boolean | null> => {
  let off: boolean;
  try {
    off = await prisma.$transaction(async (tx) => {
      await lockUser(tx, userId);
      const user = await tx.user.findUnique({ where: { id: userId }, select: { twoFactorEnabled: true } });
      return user?.twoFactorEnabled === false;
    });
  } catch (error) {
    logger.error(
      { ...loggableError(error), userId },
      "Two-factor removal failed and its state couldn't be read"
    );
    return null;
  }
  if (!off) return false;

  try {
    await prisma.$transaction(async (tx) => {
      await lockUser(tx, userId);
      await tx.twoFactor.deleteMany({ where: { userId, user: { twoFactorEnabled: false } } });
    });
  } catch (error) {
    logger.error(
      { ...loggableError(error), userId },
      "Two-factor is off, but its row wasn't deleted; the next setup clears it"
    );
  }
  return true;
};

/**
 * What a confirmation that failed inside Better Auth's `verifyTOTP` left, settled under the user's lock:
 *
 * - `confirmed`: the row is verified, so Better Auth got through every write (it marks the row last) and
 *   failed after them. The confirmation stands, and the caller finishes it.
 * - `undone`: 2FA was on with only a pending row. Better Auth sets the flag, replaces the session, then marks
 *   the row verified, so a failure between them leaves that state, which sign-in refuses: the user would
 *   be locked out. The flag is turned back off, and the next code confirms the setup again. So it is with
 *   no row at all and no old setup, when an SSO recovery removed the setup while Better Auth confirmed it
 *   (`turnOffWithoutFactor`): the user starts over.
 * - `unchanged`, in three cases:
 *   - none of Better Auth's writes landed;
 *   - 2FA is on with no row over a setup from before 6.3, which signs in through the copy of the old setup
 *     (`requireTwoFactorUser` settles every account with 2FA on and no verified row, so this is its common
 *     case);
 *   - 2FA is on over a pending row beside a setup from before 6.3 (`twoFactorSecret` or `backupCodes` set).
 *     That is a 6.2 setup written during a mixed rollout, not a failed confirmation, and a session alone must
 *     not turn off a factor nobody presented: 2FA stays on. Sign-in then refuses every code (the pending row
 *     is the one checked), so the account fails closed until an operator resets its two-factor setup, as
 *     `repairStuckTwoFactorAfterHandler` leaves it.
 *
 * The confirmation only runs while 2FA is off, and the operation lock keeps every other 2FA change out (an SSO
 * recovery, which doesn't take it, only ever removes a setup), so what is found here is that confirmation's own
 * doing. Also run before any 2FA change on an account found
 * in the `undone` state (`requireTwoFactorUser`), for an undo that failed when it first ran.
 */
export const settleFailedConfirmation = (userId: string): Promise<"confirmed" | "undone" | "unchanged"> =>
  prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);
    const row = await tx.twoFactor.findUnique({ where: { userId }, select: { verified: true } });
    if (row?.verified) return "confirmed";
    return (await turnOffWithoutFactor(tx, userId)) ? "undone" : "unchanged";
  });
