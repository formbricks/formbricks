"use client";

import { useTranslation } from "react-i18next";
import {
  type TTwoFactorBanner,
  type TTwoFactorBannerAction,
  TWO_FACTOR_BANNERS,
} from "@/modules/ee/two-factor-auth/lib/two-factor-errors";
import { Alert, AlertButton, AlertDescription } from "@/modules/ui/components/alert";

interface TwoFactorBannerProps {
  readonly banner: TTwoFactorBanner;
  readonly onAction: (action: TTwoFactorBannerAction) => void;
}

/** A 409, 403, 429 or server error inside a 2FA dialog, with at most one action. */
export const TwoFactorBanner = ({ banner, onAction }: TwoFactorBannerProps) => {
  const { t } = useTranslation();
  const { message, action, variant } = TWO_FACTOR_BANNERS[banner.reason];

  return (
    <Alert variant={variant} data-testid="two-factor-banner">
      <AlertDescription>{message(t, banner)}</AlertDescription>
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
