"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmAuthenticatorCodeForm } from "@/modules/ee/two-factor-auth/components/confirm-authenticator-code-form";
import { ConfirmPasswordForm } from "@/modules/ee/two-factor-auth/components/confirm-password-form";
import { DisplayBackupCodes } from "@/modules/ee/two-factor-auth/components/display-backup-codes";
import { TwoFactorBanner } from "@/modules/ee/two-factor-auth/components/two-factor-banner";
import { useIsTwoFactorChangePending } from "@/modules/ee/two-factor-auth/hooks/use-two-factor-mutations";
import type { TTwoFactorEnrollment } from "@/modules/ee/two-factor-auth/lib/api-client";
import {
  type TTwoFactorBanner,
  type TTwoFactorBannerAction,
  TWO_FACTOR_BANNERS,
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
  | { name: "backupCodes"; backupCodes: string[] };

const STEP_ORDER: TEnableStep["name"][] = ["password", "code", "backupCodes"];

interface EnableTwoFactorModalProps {
  readonly email: string;
  /** A setup was started earlier and never confirmed. */
  readonly hasPendingSetup: boolean;
  readonly onClose: () => void;
  /** What the server now says: on after a confirmation, or the state a 409 revealed. */
  readonly onEnabledChange: (enabled: boolean) => void;
  readonly onPendingSetupChange: (pending: boolean) => void;
}

/**
 * Turning 2FA on, in three steps: the password starts a setup; the QR code and the code field confirm it;
 * the backup codes are shown once. Mounted only while open, so reopening starts again from the password,
 * which gives a new QR code.
 */
export const EnableTwoFactorModal = ({
  email,
  hasPendingSetup,
  onClose,
  onEnabledChange,
  onPendingSetupChange,
}: EnableTwoFactorModalProps) => {
  const { t } = useTranslation();
  const [step, setStep] = useState<TEnableStep>({ name: "password" });
  const [banner, setBanner] = useState<TTwoFactorBanner | null>(null);
  const isPending = useIsTwoFactorChangePending();

  // From the backup codes on, 2FA is on: only "Done" closes the dialog. While a request runs it can't
  // close either, or a confirmation could turn 2FA on with nobody left to show the codes to.
  const isLocked = step.name === "backupCodes" || isPending;

  const close = () => {
    // A setup left at the code step stays pending on the server; the next attempt says so.
    if (step.name === "code") onPendingSetupChange(true);
    onClose();
  };

  const onBannerAction = (action: TTwoFactorBannerAction) => {
    if (action === "start_over") {
      setBanner(null);
      setStep({ name: "password" });
      return;
    }
    const twoFactorEnabled = banner ? TWO_FACTOR_BANNERS[banner.reason].twoFactorEnabled : undefined;
    if (twoFactorEnabled !== undefined) onEnabledChange(twoFactorEnabled);
    // With 2FA on, no setup is left pending.
    if (twoFactorEnabled) onPendingSetupChange(false);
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
    <Dialog open onOpenChange={(open) => !open && !isLocked && close()}>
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
            onCancel={close}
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
            onCancel={close}
            onConfirmed={(backupCodes) => {
              setBanner(null);
              onEnabledChange(true);
              onPendingSetupChange(false);
              setStep({ name: "backupCodes", backupCodes });
            }}
          />
        )}
        {step.name === "backupCodes" && (
          <DisplayBackupCodes backupCodes={step.backupCodes} email={email} onDone={onClose} />
        )}
      </DialogContent>
    </Dialog>
  );
};
