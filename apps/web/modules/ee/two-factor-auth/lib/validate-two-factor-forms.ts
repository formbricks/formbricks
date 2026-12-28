import type { TFunction } from "i18next";
import { z } from "zod";
import {
  TWO_FACTOR_CODE_MAX_LENGTH,
  TWO_FACTOR_PASSWORD_MAX_LENGTH,
} from "@/app/api/internal/users/me/two-factor/schemas";
import { AUTHENTICATOR_CODE_PATTERN } from "@/modules/auth/lib/authenticator-code";
import type { TTwoFactorField } from "@/modules/ee/two-factor-auth/lib/two-factor-errors";

// Past the routes' input caps nothing typed can be right (an account password is at most 128 characters,
// a backup code far shorter), so the form says so in the words the server's refusal would use.
const passwordSchema = (t: TFunction) =>
  z
    .string()
    .min(1, t("workspace.settings.profile.two_factor.password_required"))
    .max(TWO_FACTOR_PASSWORD_MAX_LENGTH, t("workspace.settings.profile.two_factor.wrong_password"));

const authenticatorCodeSchema = (t: TFunction) =>
  z
    .string()
    .regex(
      AUTHENTICATOR_CODE_PATTERN,
      t("workspace.settings.profile.two_factor.authenticator_code_required")
    );

/** Step one of turning 2FA on: the account password. */
export const getTwoFactorPasswordFormSchema = (t: TFunction) => z.object({ password: passwordSchema(t) });
export type TTwoFactorPasswordFormData = z.infer<ReturnType<typeof getTwoFactorPasswordFormSchema>>;

/** Step two of turning 2FA on: the code the new authenticator entry shows. */
export const getTwoFactorCodeFormSchema = (t: TFunction) => z.object({ code: authenticatorCodeSchema(t) });
export type TTwoFactorCodeFormData = z.infer<ReturnType<typeof getTwoFactorCodeFormSchema>>;

/**
 * Turning 2FA off: the password plus one second factor. Only the field on screen is checked, so switching
 * to a backup code doesn't leave a half-typed authenticator code blocking the form.
 */
export const getTwoFactorRemovalFormSchema = (t: TFunction) =>
  z.discriminatedUnion("factor", [
    z.object({
      factor: z.literal("code"),
      password: passwordSchema(t),
      code: authenticatorCodeSchema(t),
      backupCode: z.string(),
    }),
    z.object({
      factor: z.literal("backupCode"),
      password: passwordSchema(t),
      code: z.string(),
      backupCode: z
        .string()
        .trim()
        .min(1, t("workspace.settings.profile.two_factor.backup_code_required"))
        .max(TWO_FACTOR_CODE_MAX_LENGTH, t("workspace.settings.profile.two_factor.wrong_backup_code")),
    }),
  ]);
export type TTwoFactorRemovalFormData = z.infer<ReturnType<typeof getTwoFactorRemovalFormSchema>>;

/** The message under a field the server refused (422). A reused code reads exactly like a wrong one. */
export const getTwoFactorFieldErrorMessage = (field: TTwoFactorField, t: TFunction) => {
  switch (field) {
    case "password":
      return t("workspace.settings.profile.two_factor.wrong_password");
    case "code":
      return t("workspace.settings.profile.two_factor.wrong_code");
    case "backupCode":
      return t("workspace.settings.profile.two_factor.wrong_backup_code");
  }
  throw new Error("Unhandled two-factor field", { cause: field satisfies never });
};
