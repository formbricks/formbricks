/**
 * The cap on a typed authenticator or backup code (CODING_STANDARDS.md "Input Limits"), shared by the 2FA
 * settings routes and the sign-in verify hooks. A code is 6 digits and a backup code at most 16 characters
 * plus hyphens; the cap is generous above both and applies to the raw value, before trimming.
 */
export const TWO_FACTOR_CODE_MAX_LENGTH = 64;

/** The error code the sign-in verify hooks answer a code over the cap with (422). */
export const TWO_FACTOR_CODE_TOO_LONG_CODE = "TWO_FACTOR_CODE_TOO_LONG";
