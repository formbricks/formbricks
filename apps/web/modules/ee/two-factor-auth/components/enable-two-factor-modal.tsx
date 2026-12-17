"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  TTwoFactorConfirmation,
  TTwoFactorEnrollment,
} from "@/app/api/internal/users/me/two-factor/serializers";
import { ConfirmAuthenticatorCodeForm } from "@/modules/ee/two-factor-auth/components/confirm-authenticator-code-form";
import { ConfirmPasswordForm } from "@/modules/ee/two-factor-auth/components/confirm-password-form";
import { DisplayBackupCodes } from "@/modules/ee/two-factor-auth/components/display-backup-codes";
import { TwoFactorBanner } from "@/modules/ee/two-factor-auth/components/two-factor-banner";
import { useIsTwoFactorChangePending } from "@/modules/ee/two-factor-auth/hooks/use-two-factor-mutations";
import type {
  TTwoFactorBanner,
  TTwoFactorBannerAction,
} from "@/modules/ee/two-factor-auth/lib/two-factor-errors";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";

type TEnableStep =
  | { name: "password" }
  | { name: "code"; enrollment: TTwoFactorEnrollment }
  | ({ name: "backupCodes" } & TTwoFactorConfirmation);

const STEP_ORDER: TEnableStep["name"][] = ["password", "code", "backupCodes"];

interface EnableTwoFactorModalProps {
  readonly email: string;
  /** A setup was started earlier and never confirmed. */
  readonly hasPendingSetup: boolean;
  readonly onClose: () => void;
}

/**
 * Turning 2FA on, in three steps: the password starts a setup; the QR code and the code field confirm it;
 * the backup codes are shown once. Mounted only while open, so reopening starts again from the password,
 * which gives a new QR code. The 2FA mutations keep the setting's status up to date, not the dialog.
 */
export const EnableTwoFactorModal = ({ email, hasPendingSetup, onClose }: EnableTwoFactorModalProps) => {
  const { t } = useTranslation();
  const [step, setStep] = useState<TEnableStep>({ name: "password" });
  const [banner, setBanner] = useState<TTwoFactorBanner | null>(null);
  const isPending = useIsTwoFactorChangePending();

  // From the backup codes on, 2FA is on: only "Done" closes the dialog. While a request runs it can't
  // close either, or a confirmation could turn 2FA on with nobody left to show the codes to.
  const isLocked = step.name === "backupCodes" || isPending;

  const onBannerAction = (action: TTwoFactorBannerAction) => {
    if (action === "start_over") {
      setBanner(null);
      setStep({ name: "password" });
      return;
    }
    onClose();
  };

  const bannerNode = banner ? <TwoFactorBanner banner={banner} onAction={onBannerAction} /> : null;

  const descriptions: Record<TEnableStep["name"], string> = {
    password: t("workspace.settings.profile.two_factor.turn_on_password_description"),
    code: t("workspace.settings.profile.two_factor.turn_on_code_description"),
    backupCodes: t("workspace.settings.profile.two_factor.turn_on_backup_codes_description"),
  };
  const stepIndex = STEP_ORDER.indexOf(step.name);

  return (
    <Dialog open onOpenChange={(open) => !open && !isLocked && onClose()}>
      <DialogContent hideCloseButton={isLocked} disableCloseOnOutsideClick={isLocked}>
        <DialogHeader>
          <DialogTitle>{t("workspace.settings.profile.two_factor.turn_on_title")}</DialogTitle>
          <DialogDescription>{descriptions[step.name]}</DialogDescription>
          <div className="flex gap-1.5 pt-2" aria-hidden>
            {STEP_ORDER.map((name, index) => (
              <span
                key={name}
                className={
                  index <= stepIndex
                    ? "h-1 flex-1 rounded-full bg-brand-dark"
                    : "h-1 flex-1 rounded-full bg-slate-200"
                }
              />
            ))}
          </div>
          <p className="sr-only">
            {t("workspace.settings.profile.two_factor.step_of", {
              step: stepIndex + 1,
              total: STEP_ORDER.length,
            })}
          </p>
        </DialogHeader>

        {step.name === "password" && (
          <ConfirmPasswordForm
            showRestartHint={hasPendingSetup}
            banner={bannerNode}
            onBanner={setBanner}
            onCancel={onClose}
            onStarted={(enrollment) => {
              setBanner(null);
              setStep({ name: "code", enrollment });
            }}
          />
        )}
        {step.name === "code" && (
          <ConfirmAuthenticatorCodeForm
            enrollment={step.enrollment}
            banner={bannerNode}
            onBanner={setBanner}
            onCancel={onClose}
            onConfirmed={(confirmation) => {
              setBanner(null);
              setStep({ name: "backupCodes", ...confirmation });
            }}
          />
        )}
        {step.name === "backupCodes" && (
          <DisplayBackupCodes
            backupCodes={step.backupCodes}
            email={email}
            signInAgain={step.signInAgain}
            // The change ended this session too: once the codes are saved, the next stop is signing in.
            onDone={step.signInAgain ? () => window.location.assign("/auth/login") : onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
};
