"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { FormProvider, type SubmitHandler, useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import type { TTwoFactorBanner } from "@/modules/ee/two-factor-auth/components/two-factor-banner";
import { useFocusWhenSettled } from "@/modules/ee/two-factor-auth/hooks/use-focus-when-settled";
import { useStartTwoFactorEnrollment } from "@/modules/ee/two-factor-auth/hooks/use-two-factor-mutations";
import type { TTwoFactorEnrollment } from "@/modules/ee/two-factor-auth/lib/api-client";
import { toTwoFactorDialogError } from "@/modules/ee/two-factor-auth/lib/two-factor-errors";
import {
  type TTwoFactorPasswordFormData,
  getTwoFactorFieldErrorMessage,
  getTwoFactorPasswordFormSchema,
} from "@/modules/ee/two-factor-auth/lib/validate-two-factor-forms";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { DialogBody, DialogFooter } from "@/modules/ui/components/dialog";
import { FormControl, FormError, FormField, FormItem, FormLabel } from "@/modules/ui/components/form";
import { PasswordInput } from "@/modules/ui/components/password-input";

interface ConfirmPasswordFormProps {
  /** A setup was started before and never confirmed: say that continuing voids its QR code. */
  readonly showRestartHint: boolean;
  readonly banner: React.ReactNode;
  readonly onStarted: (enrollment: TTwoFactorEnrollment) => void;
  readonly onBanner: (banner: TTwoFactorBanner | null) => void;
  readonly onCancel: () => void;
}

/** Step one of turning 2FA on: the account password starts a setup. */
export const ConfirmPasswordForm = ({
  showRestartHint,
  banner,
  onStarted,
  onBanner,
  onCancel,
}: ConfirmPasswordFormProps) => {
  const { t } = useTranslation();
  const form = useForm<TTwoFactorPasswordFormData>({
    defaultValues: { password: "" },
    resolver: zodResolver(getTwoFactorPasswordFormSchema(t)),
  });
  const startEnrollment = useStartTwoFactorEnrollment();
  const focusWhenSettled = useFocusWhenSettled(startEnrollment.isPending, form.setFocus);

  const onSubmit: SubmitHandler<TTwoFactorPasswordFormData> = ({ password }) => {
    onBanner(null);
    startEnrollment.mutate(
      { password },
      {
        onSuccess: onStarted,
        onError: (error) => {
          const dialogError = toTwoFactorDialogError(error);
          if (dialogError.kind === "banner") {
            onBanner(dialogError);
            return;
          }
          form.setValue("password", "");
          form.setError("password", { message: getTwoFactorFieldErrorMessage(dialogError.field, t) });
          focusWhenSettled("password");
        },
      }
    );
  };

  return (
    <FormProvider {...form}>
      <form className="flex flex-col gap-y-6" onSubmit={form.handleSubmit(onSubmit)} noValidate>
        <DialogBody className="flex flex-col gap-y-4">
          {showRestartHint && (
            <Alert variant="warning" alertRole="note" data-testid="two-factor-restart-hint">
              <AlertDescription>{t("workspace.settings.profile.two_factor.restart_hint")}</AlertDescription>
            </Alert>
          )}
          {banner}
          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t("common.password")}</FormLabel>
                <FormControl>
                  <PasswordInput
                    {...field}
                    autoComplete="current-password"
                    disabled={startEnrollment.isPending}
                  />
                </FormControl>
                <FormError />
              </FormItem>
            )}
          />
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" type="button" onClick={onCancel} disabled={startEnrollment.isPending}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" loading={startEnrollment.isPending}>
            {t("common.continue")}
          </Button>
        </DialogFooter>
      </form>
    </FormProvider>
  );
};
