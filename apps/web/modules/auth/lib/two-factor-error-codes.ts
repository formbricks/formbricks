/**
 * The error code the verify hook answers with when a 2FA setup can't be read with the configured keys
 * (a changed `ENCRYPTION_KEY` or auth secret). Shared with the login form, which shows its translation of
 * `TWO_FACTOR_UNREADABLE_MESSAGE` (`auth.login.two_factor_unreadable`) instead of Better Auth's message.
 */
export const TWO_FACTOR_UNREADABLE_CODE = "TWO_FACTOR_UNREADABLE";

/**
 * The error code the verify hook answers with when another code for the same sign-in challenge is still
 * being checked. Retrying is safe: nothing was claimed or counted. Shared with the login form.
 */
export const TWO_FACTOR_CHECK_IN_PROGRESS_CODE = "TWO_FACTOR_CHECK_IN_PROGRESS";

/** What the verify hook and the 2FA routes answer with for an unreadable setup. */
export const TWO_FACTOR_UNREADABLE_MESSAGE =
  "We can't check your authenticator or backup code. Contact your administrator.";
