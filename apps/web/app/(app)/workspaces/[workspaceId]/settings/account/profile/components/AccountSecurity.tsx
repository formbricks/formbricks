"use client";

import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiQueryClientProvider } from "@/modules/api/components/api-query-client-provider";
import { DisableTwoFactorModal } from "@/modules/ee/two-factor-auth/components/disable-two-factor-modal";
import { EnableTwoFactorModal } from "@/modules/ee/two-factor-auth/components/enable-two-factor-modal";
import { Switch } from "@/modules/ui/components/switch";

interface AccountSecurityProps {
  readonly email: string;
  readonly twoFactorEnabled: boolean;
  /** A setup was started and never confirmed. */
  readonly hasPendingTwoFactorSetup: boolean;
}

/**
 * The 2FA switch. Its state starts from the page and then follows each answer from the 2FA routes, so a
 * change shows without reloading the page.
 */
export const AccountSecurity = ({
  email,
  twoFactorEnabled: initialEnabled,
  hasPendingTwoFactorSetup,
}: AccountSecurityProps) => {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState(initialEnabled);
  const [hasPendingSetup, setHasPendingSetup] = useState(hasPendingTwoFactorSetup);
  const [openDialog, setOpenDialog] = useState<"enable" | "disable" | null>(null);
  const switchRef = useRef<HTMLButtonElement>(null);
  // Radix returns focus to a Dialog.Trigger on close, and the switch isn't one: without this, focus would
  // drop to the page once the dialog unmounts.
  const closeDialog = () => {
    setOpenDialog(null);
    requestAnimationFrame(() => switchRef.current?.focus());
  };

  return (
    <ApiQueryClientProvider>
      <div className="flex items-center gap-x-4">
        <Switch
          ref={switchRef}
          id="two-factor-switch"
          checked={enabled}
          onCheckedChange={(checked) => setOpenDialog(checked ? "enable" : "disable")}
          aria-describedby="two-factor-switch-description"
        />
        <div className="flex flex-col">
          <label htmlFor="two-factor-switch" className="text-sm font-semibold text-slate-800">
            {t("workspace.settings.profile.two_factor.title")}
          </label>
          <p id="two-factor-switch-description" className="text-xs text-slate-600">
            {t("workspace.settings.profile.two_factor.switch_description")}
          </p>
        </div>
      </div>
      {openDialog === "enable" && (
        <EnableTwoFactorModal
          email={email}
          hasPendingSetup={hasPendingSetup}
          onClose={closeDialog}
          onEnabledChange={setEnabled}
          onPendingSetupChange={setHasPendingSetup}
        />
      )}
      {openDialog === "disable" && (
        <DisableTwoFactorModal onClose={closeDialog} onEnabledChange={setEnabled} />
      )}
    </ApiQueryClientProvider>
  );
};
