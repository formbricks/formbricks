"use client";

import { useTranslation } from "react-i18next";
import { useFocusWhenSettled } from "@/modules/ee/two-factor-auth/hooks/use-focus-when-settled";
import {
  type TTwoFactorBanner,
  type TTwoFactorField,
  toTwoFactorDialogError,
} from "@/modules/ee/two-factor-auth/lib/two-factor-errors";
import { getTwoFactorFieldErrorMessage } from "@/modules/ee/two-factor-auth/lib/validate-two-factor-forms";

/** The react-hook-form calls the handler makes, narrowed to the 2FA fields the dialog shows. */
interface TTwoFactorFormControls<TField extends TTwoFactorField> {
  setValue: (field: TField, value: "") => void;
  setError: (field: TField, error: { message: string }) => void;
  setFocus: (field: TField) => void;
}

interface UseTwoFactorErrorHandlerOptions<TField extends TTwoFactorField> {
  readonly form: TTwoFactorFormControls<TField>;
  /** The mutation's `isPending`: the refused field takes focus once it is enabled again. */
  readonly isPending: boolean;
  readonly onBanner: (banner: TTwoFactorBanner) => void;
  /** The field on screen that a refusal of `field` goes under. */
  readonly toFormField: (field: TTwoFactorField) => TField;
}

/**
 * The `onError` of a 2FA mutation. A banner goes to `onBanner`; a refused field (422) is emptied, gets the
 * message for what the server refused, and takes focus once the request has settled.
 */
export const useTwoFactorErrorHandler = <TField extends TTwoFactorField>({
  form,
  isPending,
  onBanner,
  toFormField,
}: UseTwoFactorErrorHandlerOptions<TField>) => {
  const { t } = useTranslation();
  const focusWhenSettled = useFocusWhenSettled(isPending, form.setFocus);

  return (error: unknown) => {
    const dialogError = toTwoFactorDialogError(error);
    if (dialogError.kind === "banner") {
      onBanner(dialogError);
      return;
    }
    const field = toFormField(dialogError.field);
    form.setValue(field, "");
    form.setError(field, { message: getTwoFactorFieldErrorMessage(dialogError.field, t) });
    focusWhenSettled(field);
  };
};
