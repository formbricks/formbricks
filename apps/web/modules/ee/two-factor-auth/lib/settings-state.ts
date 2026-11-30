import "server-only";
import { prisma } from "@formbricks/database";
import { getCredentialPasswordHash } from "@/lib/user/password";

export type TTwoFactorSettingsState = {
  /**
   * Whether the account signs in with a password, the only sign-in 2FA protects. Read from the credential
   * account, as the 2FA routes do, not from `User.identityProvider`: SSO recovery sets the provider on an
   * owner who keeps their password and 2FA, and hiding the setting from them would trap 2FA on.
   */
  hasPassword: boolean;
  /** A setup was started and never confirmed: starting again gives a new QR code and voids the old one. */
  hasPendingSetup: boolean;
};

/** What the 2FA setting needs to know about the signed-in user before it renders. */
export const getTwoFactorSettingsState = async (userId: string): Promise<TTwoFactorSettingsState> => {
  const [passwordHash, twoFactor] = await Promise.all([
    getCredentialPasswordHash(userId),
    prisma.twoFactor.findUnique({ where: { userId }, select: { verified: true } }),
  ]);
  return { hasPassword: passwordHash !== null, hasPendingSetup: twoFactor !== null && !twoFactor.verified };
};
