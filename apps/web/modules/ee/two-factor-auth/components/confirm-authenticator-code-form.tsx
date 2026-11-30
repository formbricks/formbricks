"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { CopyIcon } from "lucide-react";
import Image from "next/image";
import { useEffect } from "react";
import { Controller, type SubmitHandler, useForm } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { copyToClipboard } from "@/lib/utils/clipboard";
import { AuthenticatorCodeField } from "@/modules/ee/two-factor-auth/components/authenticator-code-field";
import type { TTwoFactorBanner } from "@/modules/ee/two-factor-auth/components/two-factor-banner";
import { useFocusWhenSettled } from "@/modules/ee/two-factor-auth/hooks/use-focus-when-settled";
import { useConfirmTwoFactorEnrollment } from "@/modules/ee/two-factor-auth/hooks/use-two-factor-mutations";
import type { TTwoFactorEnrollment } from "@/modules/ee/two-factor-auth/lib/api-client";
import { toTwoFactorDialogError } from "@/modules/ee/two-factor-auth/lib/two-factor-errors";
import {
  type TTwoFactorCodeFormData,
  getTwoFactorCodeFormSchema,
  getTwoFactorFieldErrorMessage,
} from "@/modules/ee/two-factor-auth/lib/validate-two-factor-forms";
import { Button } from "@/modules/ui/components/button";
import { DialogBody, DialogFooter } from "@/modules/ui/components/dialog";

interface ConfirmAuthenticatorCodeFormProps {
  readonly enrollment: TTwoFactorEnrollment;
  readonly banner: React.ReactNode;
  readonly onConfirmed: (backupCodes: string[]) => void;
  readonly onBanner: (banner: TTwoFactorBanner | null) => void;
  readonly onCancel: () => void;
}

/** The key grouped in fours, the way authenticator apps show it, so it is easier to type. */
const groupKey = (secret: string) => secret.match(/.{1,4}/g)?.join(" ") ?? secret;

/**
 * Step two of turning 2FA on: scan the QR code (or type the key in), then confirm with the code the app
 * shows, on one screen.
 */
export const ConfirmAuthenticatorCodeForm = ({
  enrollment,
  banner,
  onConfirmed,
  onBanner,
  onCancel,
}: ConfirmAuthenticatorCodeFormProps) => {
  const { t } = useTranslation();
  const form = useForm<TTwoFactorCodeFormData>({
    defaultValues: { code: "" },
    resolver: zodResolver(getTwoFactorCodeFormSchema(t)),
  });
  const confirmEnrollment = useConfirmTwoFactorEnrollment();

  // The step before is gone, and focus with it: start this one at the code field.
  useEffect(() => {
    form.setFocus("code");
  }, [form]);
  const focusWhenSettled = useFocusWhenSettled(confirmEnrollment.isPending, form.setFocus);

  const onSubmit: SubmitHandler<TTwoFactorCodeFormData> = ({ code }) => {
    onBanner(null);
    confirmEnrollment.mutate(
      { code },
      {
        onSuccess: ({ backupCodes }) => onConfirmed(backupCodes),
        onError: (error) => {
          const dialogError = toTwoFactorDialogError(error);
          if (dialogError.kind === "banner") {
            onBanner(dialogError);
            return;
          }
          form.setValue("code", "");
          form.setError("code", { message: getTwoFactorFieldErrorMessage(dialogError.field, t) });
          focusWhenSettled("code");
        },
      }
    );
  };

  const copyKey = async () => {
    if (await copyToClipboard(enrollment.secret)) {
      toast.success(t("common.copied_to_clipboard"));
    } else {
      toast.error(t("common.failed_to_copy_to_clipboard"));
    }
  };

  return (
    <form className="flex flex-col gap-y-6" onSubmit={form.handleSubmit(onSubmit)} noValidate>
      <DialogBody className="flex flex-col gap-y-5">
        {banner}
        <div className="flex flex-wrap items-center gap-4">
          <Image
            src={enrollment.qrCodeDataUrl}
            alt={t("workspace.settings.profile.two_factor.qr_code_alt")}
            width={160}
            height={160}
            unoptimized
            className="rounded-md border border-slate-200 bg-white"
            data-testid="two-factor-qr-code"
          />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <p className="text-xs text-slate-500">
              {t("workspace.settings.profile.two_factor.manual_key_hint")}
            </p>
            <code
              className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 font-mono text-sm break-all text-slate-800"
              data-testid="two-factor-secret">
              {groupKey(enrollment.secret)}
            </code>
            <Button variant="secondary" size="sm" type="button" className="self-start" onClick={copyKey}>
              <CopyIcon className="size-4" aria-hidden />
              {t("workspace.settings.profile.two_factor.copy_key")}
            </Button>
          </div>
        </div>
        <Controller
          control={form.control}
          name="code"
          render={({ field, fieldState }) => (
            <AuthenticatorCodeField
              ref={field.ref}
              label={t("workspace.settings.profile.two_factor.authenticator_code")}
              value={field.value}
              onChange={field.onChange}
              error={fieldState.error?.message}
              disabled={confirmEnrollment.isPending}
            />
          )}
        />
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" type="button" onClick={onCancel} disabled={confirmEnrollment.isPending}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" loading={confirmEnrollment.isPending}>
          {t("workspace.settings.profile.two_factor.turn_on")}
        </Button>
      </DialogFooter>
    </form>
  );
};
