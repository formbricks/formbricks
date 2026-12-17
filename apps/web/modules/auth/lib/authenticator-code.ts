/**
 * An authenticator code: the digits an authenticator app shows. One source for Better Auth's
 * `twoFactor()` options, the reuse check's step finder and every form that asks for a code.
 */
export const AUTHENTICATOR_CODE_DIGITS = 6;

/** A whole authenticator code, as a form accepts it. */
export const AUTHENTICATOR_CODE_PATTERN = new RegExp(String.raw`^\d{${AUTHENTICATOR_CODE_DIGITS}}$`);
