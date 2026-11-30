/**
 * The error code the verify hook answers with when a 2FA setup can't be read with the configured keys
 * (a changed `ENCRYPTION_KEY` or auth secret). Shared with the login form, which shows it as "We can't
 * check your two-factor code. Contact your administrator." instead of Better Auth's message.
 */
export const TWO_FACTOR_UNREADABLE_CODE = "TWO_FACTOR_UNREADABLE";
