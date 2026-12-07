import { isAPIError } from "better-auth/api";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { PASSWORD_RESET_DISABLED_ERROR_CODE } from "@formbricks/types/errors";
import type { AuthHookContext } from "@/modules/ee/sso/lib/better-auth-hooks";
import { requirePasswordResetEnabledBeforeHandler } from "./better-auth-password-reset-gate";

const constants = vi.hoisted(() => ({ passwordResetDisabled: false }));
vi.mock("@/lib/constants", () => ({
  get PASSWORD_RESET_DISABLED() {
    return constants.passwordResetDisabled;
  },
}));

const ctxFor = (path: string) => ({ path }) as unknown as AuthHookContext;

const rejectionOf = async (path: string): Promise<unknown> => {
  try {
    await requirePasswordResetEnabledBeforeHandler(ctxFor(path));
  } catch (error) {
    return error;
  }
  throw new Error(`expected ${path} to be rejected`);
};

describe("requirePasswordResetEnabledBeforeHandler (ENG-2105 password-reset disabled gate)", () => {
  beforeEach(() => {
    constants.passwordResetDisabled = false;
  });

  test.each(["/request-password-reset", "/reset-password", "/sign-in/email"])(
    "allows %s when password reset is NOT disabled",
    async (path) => {
      await expect(requirePasswordResetEnabledBeforeHandler(ctxFor(path))).resolves.toBeUndefined();
    }
  );

  test.each(["/request-password-reset", "/reset-password"])(
    "rejects %s with FORBIDDEN and the stable password_reset_disabled code when password reset is disabled",
    async (path) => {
      constants.passwordResetDisabled = true;

      const error = await rejectionOf(path);

      expect(isAPIError(error)).toBe(true);
      expect(error).toMatchObject({
        status: "FORBIDDEN",
        body: { code: PASSWORD_RESET_DISABLED_ERROR_CODE, message: "Password reset is disabled" },
      });
    }
  );

  test("the error code is the locale-independent marker clients map to a translated message", () => {
    expect(PASSWORD_RESET_DISABLED_ERROR_CODE).toBe("password_reset_disabled");
  });

  test.each(["/sign-in/email", "/sign-up/email", "/delete-user"])(
    "allows %s even when password reset is disabled",
    async (path) => {
      constants.passwordResetDisabled = true;

      await expect(requirePasswordResetEnabledBeforeHandler(ctxFor(path))).resolves.toBeUndefined();
    }
  );
});
