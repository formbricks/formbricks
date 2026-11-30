import "server-only";
import { prisma } from "@formbricks/database";
import { credentialPasswordAccountWhere } from "@/lib/user/password";

export type TTwoFactorSettingsState = {
  /**
   * Whether the account signs in with a password, the only sign-in 2FA protects. Read from the credential
   * account with the same filter the 2FA routes use, not from `User.identityProvider`: SSO recovery sets
   * the provider on an owner who keeps their password and 2FA, and hiding the setting would trap 2FA on.
   */
  hasPassword: boolean;
  /** A setup was started and never confirmed: starting again gives a new QR code and voids the old one. */
  hasPendingSetup: boolean;
};

/** What the 2FA setting needs to know about the signed-in user before it renders, in one query. */
export const getTwoFactorSettingsState = async (userId: string): Promise<TTwoFactorSettingsState> => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      twoFactor: { select: { verified: true } },
      accounts: { where: credentialPasswordAccountWhere(userId), select: { id: true }, take: 1 },
    },
  });
  return {
    hasPassword: (user?.accounts.length ?? 0) > 0,
    hasPendingSetup: user?.twoFactor ? !user.twoFactor.verified : false,
  };
};
