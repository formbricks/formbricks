import type { TFunction } from "i18next";
import {
  TWO_FACTOR_CHECK_IN_PROGRESS_CODE,
  TWO_FACTOR_UNREADABLE_CODE,
} from "@/modules/auth/lib/two-factor-error-codes";

/**
 * What the login form says when Better Auth refuses the second factor, by its error code. A setup the
 * server can't read (a changed key) is the administrator's to fix, not the user's, so it gets its own
 * message. Each message is a literal `t("…")` call, since the translation scanner only counts those; an
 * unknown code gets the generic message rather than Better Auth's English text.
 */
export const getTwoFactorSignInErrorMessage = (
  error: { code?: string; status?: number },
  t: TFunction
): string => {
  switch (error.code) {
    case TWO_FACTOR_UNREADABLE_CODE:
      return t("auth.login.two_factor_unreadable");
    case TWO_FACTOR_CHECK_IN_PROGRESS_CODE:
      return t("auth.login.two_factor_check_in_progress");
    case "INVALID_CODE":
      return t("auth.login.two_factor_wrong_code");
    case "INVALID_BACKUP_CODE":
      return t("auth.login.two_factor_wrong_backup_code");
    case "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE":
      return t("auth.login.two_factor_too_many_attempts");
    case "ACCOUNT_TEMPORARILY_LOCKED":
      return t("auth.login.two_factor_locked");
    case "INVALID_TWO_FACTOR_COOKIE":
      return t("auth.login.two_factor_sign_in_expired");
    default:
      return error.status === 429
        ? t("auth.login.two_factor_rate_limited")
        : t("common.something_went_wrong");
  }
};
