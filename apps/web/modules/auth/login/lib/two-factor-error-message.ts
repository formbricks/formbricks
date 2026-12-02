import type { TFunction } from "i18next";
import { TWO_FACTOR_UNREADABLE_CODE } from "@/modules/auth/lib/two-factor-error-codes";

/**
 * What the login form says when Better Auth refuses the second factor. A setup the server can't read (a
 * changed key) is the administrator's to fix, not the user's, so it gets its own message.
 */
export const getTwoFactorSignInErrorMessage = (
  error: { code?: string; message?: string },
  t: TFunction
): string =>
  error.code === TWO_FACTOR_UNREADABLE_CODE
    ? t("auth.login.two_factor_unreadable")
    : (error.message ?? t("common.something_went_wrong"));
