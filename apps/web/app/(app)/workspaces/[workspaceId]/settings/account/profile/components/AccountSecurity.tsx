"use client";

import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DisableTwoFactorModal } from "@/modules/ee/two-factor-auth/components/disable-two-factor-modal";
import { EnableTwoFactorModal } from "@/modules/ee/two-factor-auth/components/enable-two-factor-modal";
import { useTwoFactorStatus } from "@/modules/ee/two-factor-auth/hooks/use-two-factor-status";
import { Switch } from "@/modules/ui/components/switch";

interface AccountSecurityProps {
  readonly email: string;
  readonly twoFactorEnabled: boolean;
  /** A setup was started and never confirmed. */
  readonly hasPendingTwoFactorSetup: boolean;
  /** When the server read the two values above (ms since the epoch); a new value is a fresh read. */
  readonly twoFactorStatusReadAt: number;
}

/**
 * The 2FA switch. Its state is the 2FA status query, seeded from the page and updated by the 2FA mutations
 * with each answer from the 2FA routes, so a change shows without reloading the page. Renders under the
 * page's `ApiQueryClientProvider`.
 */
export const AccountSecurity = ({
  email,
  twoFactorEnabled,
  hasPendingTwoFactorSetup,
  twoFactorStatusReadAt,
}: AccountSecurityProps) => {
  const { t } = useTranslation();
  const { enabled, hasPendingSetup } = useTwoFactorStatus(
    { enabled: twoFactorEnabled, hasPendingSetup: hasPendingTwoFactorSetup },
    twoFactorStatusReadAt
  );
  const [openDialog, setOpenDialog] = useState<"enable" | "disable" | null>(null);
  const switchRef = useRef<HTMLButtonElement>(null);
  // Radix returns focus to a Dialog.Trigger on close, and the switch isn't one: without this, focus would
  // drop to the page once the dialog unmounts.
  const closeDialog = () => {
    setOpenDialog(null);
    requestAnimationFrame(() => switchRef.current?.focus());
  };

  return (
    <>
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
        <EnableTwoFactorModal email={email} hasPendingSetup={hasPendingSetup} onClose={closeDialog} />
      )}
      {openDialog === "disable" && <DisableTwoFactorModal onClose={closeDialog} />}
    </>
  );
};
