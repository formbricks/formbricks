import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/lib/utils/loggable-error";

/**
 * Both writes below decide from two rows, the user's 2FA flag and the `TwoFactor` row, so each takes the
 * user's row `FOR UPDATE` first. A start-over and a confirmation for the same user then run one after the
 * other, and the statements after the lock read what the other committed: neither can act on a state the
 * other has just changed.
 */
const lockUser = (tx: Prisma.TransactionClient, userId: string) =>
  tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${userId} FOR UPDATE`;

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
 * Sets `User.twoFactorEnabled` once Better Auth has verified the row, and says whether sign-in now asks for
 * the second factor. Better Auth sets the flag only when the session's snapshot of the user says it is
 * off; a snapshot older than a change made outside Better Auth says on, and the row would be verified
 * while sign-in still skipped the second factor. Old setup columns from before 6.3 are cleared in the same
 * write, so the verify-hook fallback can never copy an abandoned secret back.
 *
 * The flag is set only while the verified row exists, under the user's lock, so a start-over can't leave
 * 2FA on with nothing to check a code against. When the write fails and the flag is still off, the row
 * goes back to pending and the next code confirms it again. If that fails too, the verified row stays with
 * 2FA off, and starting over clears it (`clearInertTwoFactorRow`).
 */
export const turnOnForSignIn = async (userId: string): Promise<boolean> => {
  try {
    return await prisma.$transaction(async (tx) => {
      await lockUser(tx, userId);
      const { count } = await tx.user.updateMany({
        where: { id: userId, twoFactor: { is: { verified: true } } },
        data: { twoFactorEnabled: true, twoFactorSecret: null, backupCodes: null },
      });
      // No verified row any more (a start-over cleared it): the flag was off, and stays off.
      return count > 0;
    });
  } catch (error) {
    logger.error({ ...loggableError(error), userId }, "2FA confirmed but User.twoFactorEnabled not set");
  }
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { twoFactorEnabled: true } });
  if (user?.twoFactorEnabled) return true;
  await prisma.twoFactor.updateMany({
    where: { userId, verified: true },
    data: { verified: false, lastAcceptedStep: null },
  });
  return false;
};
