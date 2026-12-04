import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import type { TUserLocale } from "@formbricks/types/user";
import { credentialPasswordAccountWhere } from "./password";

/** A user's 2FA standing: what the 2FA setting renders from and what the 2FA routes act on. */
export type TTwoFactorAccount = {
  id: string;
  email: string;
  locale: TUserLocale;
  /**
   * Whether the account signs in with a password, the only sign-in 2FA protects. Read from the credential
   * account (the row `verifyUserPassword` checks), not from `User.identityProvider`: SSO recovery sets the
   * provider on an owner who keeps their password and 2FA, and refusing them would trap 2FA on.
   */
  hasPassword: boolean;
  /** Whether sign-in asks for a second factor. An account with only pre-6.3 data has it set too. */
  twoFactorEnabled: boolean;
  /** Better Auth's row: unverified while a setup is pending, verified once it is confirmed. */
  twoFactor: { verified: boolean } | null;
};

/**
 * The user's 2FA standing from one snapshot, or `null` when the user doesn't exist. Prisma loads the nested
 * relations with separate statements, so they run in a REPEATABLE READ transaction: a confirmation committing
 * between them could otherwise pair the flag still off with a row already verified.
 */
export const getTwoFactorAccount = async (userId: string): Promise<TTwoFactorAccount | null> => {
  // A batch transaction: one snapshot without an interactive transaction's connection wait (`maxWait`).
  const [user] = await prisma.$transaction(
    [
      prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          locale: true,
          twoFactorEnabled: true,
          twoFactor: { select: { verified: true } },
          accounts: { where: credentialPasswordAccountWhere(userId), select: { id: true }, take: 1 },
        },
      }),
    ],
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
  );
  if (!user) return null;
  const { accounts, ...rest } = user;
  // The column is a plain string holding a `ZUserLocale` value (same cast as `getUserLocale` in auth.ts).
  return { ...rest, locale: user.locale as TUserLocale, hasPassword: accounts.length > 0 };
};

/** A setup was started and never confirmed: starting again gives a new key and voids the old one. */
export const hasPendingTwoFactorSetup = (account: Pick<TTwoFactorAccount, "twoFactor">): boolean =>
  account.twoFactor?.verified === false;
