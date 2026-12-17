import { z } from "zod";
import { TWO_FACTOR_CODE_MAX_LENGTH } from "@/modules/auth/lib/two-factor-limits";

/**
 * Caps for the 2FA routes (CODING_STANDARDS.md "Input Limits"). The password is checked, never stored, so
 * it gets no policy here: a wrong one answers 422, not 400. bcrypt reads at most 72 bytes whatever it is
 * given, so the cap only bounds the request. A code is 6 digits, a backup code 16 hex characters plus
 * hyphens; anything up to the cap that isn't one fails the check like any wrong code.
 */
export const TWO_FACTOR_PASSWORD_MAX_LENGTH = 1024;
export { TWO_FACTOR_CODE_MAX_LENGTH };

const ZPassword = z.string().min(1).max(TWO_FACTOR_PASSWORD_MAX_LENGTH);
// The cap applies to the raw value, before trimming, so padding can't carry an oversized one past it.
const ZCode = z.string().max(TWO_FACTOR_CODE_MAX_LENGTH).trim().min(1);

/** `POST /api/internal/users/me/two-factor/enrollment`: start a setup with the account password. */
export const ZTwoFactorEnrollmentBody = z.object({ password: ZPassword }).strict();
export type TTwoFactorEnrollmentBody = z.infer<typeof ZTwoFactorEnrollmentBody>;

/** `POST /api/internal/users/me/two-factor/enrollment/confirmation`: confirm it with an authenticator code. */
export const ZTwoFactorConfirmationBody = z.object({ code: ZCode }).strict();
export type TTwoFactorConfirmationBody = z.infer<typeof ZTwoFactorConfirmationBody>;

/**
 * `POST /api/internal/users/me/two-factor/removal`: the password plus exactly one second factor, an
 * authenticator code or a backup code.
 */
export const ZTwoFactorRemovalBody = z.union([
  z.object({ password: ZPassword, code: ZCode }).strict(),
  z.object({ password: ZPassword, backupCode: ZCode }).strict(),
]);
export type TTwoFactorRemovalBody = z.infer<typeof ZTwoFactorRemovalBody>;
