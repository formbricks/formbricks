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

/**
 * A confirmed setup's backup codes, as stored. No route returns them again. `signInAgain` is set when the
 * change signed this browser's session out with the others (its replacement session couldn't be told
 * apart), so the client shows the codes and then sends the user to sign in.
 */
export type TTwoFactorConfirmation = {
  backupCodes: string[];
  signInAgain: boolean;
};

export const serializeTwoFactorEnrollment = ({
  totpUri,
  qrCodeDataUrl,
  secret,
}: TTwoFactorEnrollment): TTwoFactorEnrollment => ({ totpUri, qrCodeDataUrl, secret });

export const serializeTwoFactorConfirmation = ({
  backupCodes,
  signInAgain,
}: TTwoFactorConfirmation): TTwoFactorConfirmation => ({ backupCodes, signInAgain });
