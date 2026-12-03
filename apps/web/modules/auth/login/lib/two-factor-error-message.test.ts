import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import { TWO_FACTOR_ERROR_CODES } from "@/modules/auth/lib/better-auth-two-factor-errors";
import {
  TWO_FACTOR_CHECK_IN_PROGRESS_CODE,
  TWO_FACTOR_UNREADABLE_CODE,
} from "@/modules/auth/lib/two-factor-error-codes";
import { getTwoFactorSignInErrorMessage } from "./two-factor-error-message";

const t = ((key: string) => key) as unknown as TFunction;

describe("getTwoFactorSignInErrorMessage", () => {
  test("names the administrator for a setup the server can't read", () => {
    expect(getTwoFactorSignInErrorMessage({ code: TWO_FACTOR_UNREADABLE_CODE }, t)).toBe(
      "auth.login.two_factor_unreadable"
    );
  });

  test("asks to wait and retry while another code for the sign-in is being checked", () => {
    expect(getTwoFactorSignInErrorMessage({ code: TWO_FACTOR_CHECK_IN_PROGRESS_CODE, status: 409 }, t)).toBe(
      "auth.login.two_factor_check_in_progress"
    );
  });

  // Better Auth's own codes, so a rename upstream fails here instead of falling back to the generic message.
  test.each([
    [TWO_FACTOR_ERROR_CODES.INVALID_CODE.code, "auth.login.two_factor_wrong_code"],
    [TWO_FACTOR_ERROR_CODES.INVALID_BACKUP_CODE.code, "auth.login.two_factor_wrong_backup_code"],
    [
      TWO_FACTOR_ERROR_CODES.TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE.code,
      "auth.login.two_factor_too_many_attempts",
    ],
    [TWO_FACTOR_ERROR_CODES.ACCOUNT_TEMPORARILY_LOCKED.code, "auth.login.two_factor_locked"],
    [TWO_FACTOR_ERROR_CODES.INVALID_TWO_FACTOR_COOKIE.code, "auth.login.two_factor_sign_in_expired"],
  ])("translates %s", (code, key) => {
    expect(getTwoFactorSignInErrorMessage({ code, status: 400 }, t)).toBe(key);
  });

  test("says to wait when the request was rate limited", () => {
    expect(getTwoFactorSignInErrorMessage({ status: 429 }, t)).toBe("auth.login.two_factor_rate_limited");
  });

  test("shows the generic message for anything else, never Better Auth's English text", () => {
    expect(getTwoFactorSignInErrorMessage({ code: "TOTP_NOT_ENABLED", status: 400 }, t)).toBe(
      "common.something_went_wrong"
    );
    expect(getTwoFactorSignInErrorMessage({}, t)).toBe("common.something_went_wrong");
  });
});
