/**
 * The 2FA routes' success bodies. Each lists every field that leaves the server: a setup secret and the
 * backup codes are credentials, so nothing else rides along.
 */

/** A started setup: what the authenticator app needs. `secret` is for typing in by hand, readable only now. */
export type TTwoFactorEnrollment = {
  totpUri: string;
  qrCodeDataUrl: string;
  secret: string;
};

/** A confirmed setup's backup codes, as stored. No route returns them again. */
export type TTwoFactorConfirmation = {
  backupCodes: string[];
};

export const serializeTwoFactorEnrollment = ({
  totpUri,
  qrCodeDataUrl,
  secret,
}: TTwoFactorEnrollment): TTwoFactorEnrollment => ({ totpUri, qrCodeDataUrl, secret });

export const serializeTwoFactorConfirmation = (backupCodes: string[]): TTwoFactorConfirmation => ({
  backupCodes,
});
