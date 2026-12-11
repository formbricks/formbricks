"use client";

import Link from "next/link";
import posthog from "posthog-js";
import { useTranslation } from "react-i18next";
import {
  type TLiteLicenseFeature,
  getLiteLicenseRequestUrl,
} from "@/modules/ee/license-check/lib/lite-license";
import { Button } from "@/modules/ui/components/button";

/**
 * The free path on a self-hosted instance without a license: one button to request the Lite key. It wins
 * over a paid upsell wherever Lite would do.
 */
export const LiteLicenseRequestButton = ({ feature }: { readonly feature: TLiteLicenseFeature }) => {
  const { t } = useTranslation();

  const handleClick = () => {
    if (posthog.__loaded) {
      posthog.capture("lite_license_cta_clicked", { feature });
    }
  };

  return (
    <Button asChild>
      <Link
        href={getLiteLicenseRequestUrl(feature)}
        target="_blank"
        rel="noopener noreferrer nofollow"
        referrerPolicy="no-referrer"
        onClick={handleClick}>
        {t("common.request_lite_license")}
      </Link>
    </Button>
  );
};
