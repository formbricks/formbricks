"use client";

import { useTranslation } from "react-i18next";
import {
  type TTwoFactorBannerAction,
  type TTwoFactorBannerReason,
  getTwoFactorBannerAction,
} from "@/modules/ee/two-factor-auth/lib/two-factor-errors";
import { Alert, AlertButton, AlertDescription } from "@/modules/ui/components/alert";

export type TTwoFactorBanner = { reason: TTwoFactorBannerReason; retryAfterMinutes?: number };

interface TwoFactorBannerProps {
  readonly banner: TTwoFactorBanner;
  readonly onAction: (action: Exclude<TTwoFactorBannerAction, null>) => void;
}

/** A 409, 403, 429 or server error inside a 2FA dialog, with at most one action. */
export const TwoFactorBanner = ({ banner, onAction }: TwoFactorBannerProps) => {
  const { t } = useTranslation();
  const action = getTwoFactorBannerAction(banner.reason);

  const messages: Record<TTwoFactorBannerReason, string> = {
    already_enabled: t("workspace.settings.profile.two_factor.already_enabled"),
    already_disabled: t("workspace.settings.profile.two_factor.already_disabled"),
    setup_not_started: t("workspace.settings.profile.two_factor.setup_not_started"),
    not_available: t("workspace.settings.profile.two_factor.not_available"),
    rate_limited:
      banner.retryAfterMinutes === undefined
        ? t("workspace.settings.profile.two_factor.rate_limited_later")
        : t("workspace.settings.profile.two_factor.rate_limited", { minutes: banner.retryAfterMinutes }),
    session_ended: t("workspace.settings.profile.two_factor.session_ended"),
    unreadable: t("auth.login.two_factor_unreadable"),
    backup_codes_unavailable: t("workspace.settings.profile.two_factor.backup_codes_unavailable"),
    unknown: t("workspace.settings.profile.two_factor.something_went_wrong"),
  };
  const isWarning = banner.reason === "already_enabled" || banner.reason === "already_disabled";

  return (
    <Alert variant={isWarning ? "warning" : "error"} data-testid="two-factor-banner">
      <AlertDescription>{messages[banner.reason]}</AlertDescription>
      {action && (
        <AlertButton type="button" onClick={() => onAction(action)}>
          {action === "start_over"
            ? t("workspace.settings.profile.two_factor.start_over")
            : t("common.close")}
        </AlertButton>
      )}
    </Alert>
  );
};
