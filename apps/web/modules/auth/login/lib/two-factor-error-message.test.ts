import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import { TWO_FACTOR_UNREADABLE_CODE } from "@/modules/auth/lib/two-factor-error-codes";
import { getTwoFactorSignInErrorMessage } from "./two-factor-error-message";

const t = ((key: string) => key) as unknown as TFunction;

describe("getTwoFactorSignInErrorMessage", () => {
  test("names the administrator for a setup the server can't read", () => {
    expect(getTwoFactorSignInErrorMessage({ code: TWO_FACTOR_UNREADABLE_CODE, message: "x" }, t)).toBe(
      "auth.login.two_factor_unreadable"
    );
  });

  test("shows Better Auth's message for any other refusal", () => {
    expect(getTwoFactorSignInErrorMessage({ code: "INVALID_CODE", message: "Invalid code" }, t)).toBe(
      "Invalid code"
    );
  });

  test("falls back to the generic message", () => {
    expect(getTwoFactorSignInErrorMessage({}, t)).toBe("common.something_went_wrong");
  });
});
