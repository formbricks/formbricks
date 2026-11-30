"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { Controller, FormProvider, type SubmitHandler, useForm } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { AuthenticatorCodeField } from "@/modules/ee/two-factor-auth/components/authenticator-code-field";
import { BackupCodeInput } from "@/modules/ee/two-factor-auth/components/backup-code-input";
import {
  type TTwoFactorBanner,
  TwoFactorBanner,
} from "@/modules/ee/two-factor-auth/components/two-factor-banner";
import { useFocusWhenSettled } from "@/modules/ee/two-factor-auth/hooks/use-focus-when-settled";
import { useRemoveTwoFactor } from "@/modules/ee/two-factor-auth/hooks/use-two-factor-mutations";
import { toTwoFactorDialogError } from "@/modules/ee/two-factor-auth/lib/two-factor-errors";
import {
  type TTwoFactorRemovalFormData,
  getTwoFactorFieldErrorMessage,
  getTwoFactorRemovalFormSchema,
} from "@/modules/ee/two-factor-auth/lib/validate-two-factor-forms";
import { Button } from "@/modules/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import {
  FormControl,
  FormDescription,
  FormError,
  FormField,
  FormItem,
  FormLabel,
} from "@/modules/ui/components/form";
import { PasswordInput } from "@/modules/ui/components/password-input";

interface DisableTwoFactorModalProps {
  readonly onClose: () => void;
  /** What the server now says: off after a removal, or the state a 409 revealed. */
  readonly onEnabledChange: (enabled: boolean) => void;
}

/**
 * Turning 2FA off: the password plus an authenticator code, or an unused backup code instead. Mounted only
 * while open, so every attempt starts from empty fields.
 */
export const DisableTwoFactorModal = ({ onClose, onEnabledChange }: DisableTwoFactorModalProps) => {
  const { t } = useTranslation();
  const [banner, setBanner] = useState<TTwoFactorBanner | null>(null);
  const form = useForm<TTwoFactorRemovalFormData>({
    defaultValues: { factor: "code", password: "", code: "", backupCode: "" },
    resolver: zodResolver(getTwoFactorRemovalFormSchema(t)),
  });
  const removeTwoFactor = useRemoveTwoFactor();
  const focusWhenSettled = useFocusWhenSettled(removeTwoFactor.isPending, form.setFocus);
  const factor = form.watch("factor");

  const onSubmit: SubmitHandler<TTwoFactorRemovalFormData> = (data) => {
    setBanner(null);
    const body =
      data.factor === "code"
        ? { password: data.password, code: data.code }
        : { password: data.password, backupCode: data.backupCode };
    removeTwoFactor.mutate(body, {
      onSuccess: () => {
        onEnabledChange(false);
        toast.success(t("workspace.settings.profile.two_factor.disabled_toast"));
        onClose();
      },
      onError: (error) => {
        const dialogError = toTwoFactorDialogError(error);
        if (dialogError.kind === "banner") {
          setBanner(dialogError);
          return;
        }
        const { field } = dialogError;
        form.setValue(field, "");
        form.setError(field, { message: getTwoFactorFieldErrorMessage(field, t) });
        focusWhenSettled(field);
      },
    });
  };

  const onBannerAction = () => {
    if (banner?.reason === "already_disabled") onEnabledChange(false);
    onClose();
  };

  const switchFactor = () => {
    const next = factor === "code" ? "backupCode" : "code";
    form.clearErrors(["code", "backupCode"]);
    form.setValue("factor", next);
    // The swapped-in field mounts on the next render; move the cursor there once it has.
    requestAnimationFrame(() => form.setFocus(next));
  };

  const isPending = removeTwoFactor.isPending;

  return (
    <Dialog open onOpenChange={(open) => !open && !isPending && onClose()}>
      <DialogContent hideCloseButton={isPending} disableCloseOnOutsideClick={isPending}>
        <DialogHeader>
          <DialogTitle>{t("workspace.settings.profile.two_factor.turn_off_title")}</DialogTitle>
          <DialogDescription>
            {t("workspace.settings.profile.two_factor.turn_off_description")}
          </DialogDescription>
        </DialogHeader>
        <FormProvider {...form}>
          <form className="flex flex-col gap-y-6" onSubmit={form.handleSubmit(onSubmit)} noValidate>
            <DialogBody className="flex flex-col gap-y-4">
              {banner && <TwoFactorBanner banner={banner} onAction={onBannerAction} />}
              <FormField
                control={form.control}
                name="password"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("common.password")}</FormLabel>
                    <FormControl>
                      <PasswordInput {...field} autoComplete="current-password" disabled={isPending} />
                    </FormControl>
                    <FormError />
                  </FormItem>
                )}
              />
              {factor === "code" ? (
                <Controller
                  control={form.control}
                  name="code"
                  render={({ field, fieldState }) => (
                    <AuthenticatorCodeField
                      ref={field.ref}
                      label={t("workspace.settings.profile.two_factor.authenticator_code")}
                      hint={t("workspace.settings.profile.two_factor.authenticator_code_hint")}
                      value={field.value}
                      onChange={field.onChange}
                      error={fieldState.error?.message}
                      disabled={isPending}
                    />
                  )}
                />
              ) : (
                <FormField
                  control={form.control}
                  name="backupCode"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("workspace.settings.profile.two_factor.backup_code")}</FormLabel>
                      <FormDescription>
                        {t("workspace.settings.profile.two_factor.backup_code_hint")}
                      </FormDescription>
                      <FormControl>
                        <BackupCodeInput {...field} disabled={isPending} />
                      </FormControl>
                      <FormError />
                    </FormItem>
                  )}
                />
              )}
            </DialogBody>
            <DialogFooter className="sm:justify-between">
              <Button variant="ghost" type="button" onClick={switchFactor} disabled={isPending}>
                {factor === "code"
                  ? t("workspace.settings.profile.two_factor.use_backup_code_instead")
                  : t("workspace.settings.profile.two_factor.use_authenticator_code_instead")}
              </Button>
              <div className="flex flex-col-reverse gap-2 sm:flex-row">
                <Button variant="secondary" type="button" onClick={onClose} disabled={isPending}>
                  {t("common.cancel")}
                </Button>
                <Button variant="destructive" type="submit" loading={isPending}>
                  {t("workspace.settings.profile.two_factor.turn_off")}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </FormProvider>
      </DialogContent>
    </Dialog>
  );
};
