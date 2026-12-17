import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import {
  getTwoFactorCodeFormSchema,
  getTwoFactorFieldErrorMessage,
  getTwoFactorPasswordFormSchema,
  getTwoFactorRemovalFormSchema,
} from "./validate-two-factor-forms";

const t = ((key: string) => key) as unknown as TFunction;

describe("2FA form schemas", () => {
  test("the password is required", () => {
    expect(getTwoFactorPasswordFormSchema(t).safeParse({ password: "" }).success).toBe(false);
    expect(getTwoFactorPasswordFormSchema(t).safeParse({ password: "pw" }).success).toBe(true);
  });

  test("a value past the routes' caps reads as wrong, translated, not as Zod's English", () => {
    const password = getTwoFactorPasswordFormSchema(t).safeParse({ password: "p".repeat(1025) });
    expect(password.error?.issues.map((issue) => issue.message)).toEqual([
      "workspace.settings.profile.two_factor.wrong_password",
    ]);
    const backupCode = getTwoFactorRemovalFormSchema(t).safeParse({
      factor: "backupCode",
      password: "pw",
      code: "",
      backupCode: "b".repeat(65),
    });
    expect(backupCode.error?.issues.map((issue) => issue.message)).toEqual([
      "workspace.settings.profile.two_factor.wrong_backup_code",
    ]);
  });

  test.each([
    ["123456", true],
    ["12345", false],
    ["1234567", false],
    ["12a456", false],
  ])("an authenticator code of %j is valid: %s", (code, valid) => {
    expect(getTwoFactorCodeFormSchema(t).safeParse({ code }).success).toBe(valid);
  });

  test("turning off checks only the factor on screen", () => {
    const schema = getTwoFactorRemovalFormSchema(t);
    expect(
      schema.safeParse({ factor: "code", password: "pw", code: "123456", backupCode: "half" }).success
    ).toBe(true);
    expect(
      schema.safeParse({ factor: "backupCode", password: "pw", code: "12", backupCode: "a1b2-c3d4" }).success
    ).toBe(true);
    expect(
      schema.safeParse({ factor: "backupCode", password: "pw", code: "", backupCode: "  " }).success
    ).toBe(false);
    expect(schema.safeParse({ factor: "code", password: "", code: "123456", backupCode: "" }).success).toBe(
      false
    );
  });

  test.each([
    ["password", "workspace.settings.profile.two_factor.wrong_password"],
    ["code", "workspace.settings.profile.two_factor.wrong_code"],
    ["backupCode", "workspace.settings.profile.two_factor.wrong_backup_code"],
  ] as const)("a refused %s gets its own message", (field, key) => {
    expect(getTwoFactorFieldErrorMessage(field, t)).toBe(key);
  });
});
