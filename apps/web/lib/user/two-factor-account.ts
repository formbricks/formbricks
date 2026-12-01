import "server-only";
import { prisma } from "@formbricks/database";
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

/** The user's 2FA standing in one query, or `null` when the user doesn't exist. */
export const getTwoFactorAccount = async (userId: string): Promise<TTwoFactorAccount | null> => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      locale: true,
      twoFactorEnabled: true,
      twoFactor: { select: { verified: true } },
      accounts: { where: credentialPasswordAccountWhere(userId), select: { id: true }, take: 1 },
    },
  });
  if (!user) return null;
  const { accounts, ...rest } = user;
  // The column is a plain string holding a `ZUserLocale` value (same cast as `getUserLocale` in auth.ts).
  return { ...rest, locale: user.locale as TUserLocale, hasPassword: accounts.length > 0 };
};

/** A setup was started and never confirmed: starting again gives a new key and voids the old one. */
export const hasPendingTwoFactorSetup = (account: Pick<TTwoFactorAccount, "twoFactor">): boolean =>
  account.twoFactor?.verified === false;
