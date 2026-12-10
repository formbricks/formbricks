"use client";

import Link from "next/link";
import posthog from "posthog-js";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import {
  type TLiteLicenseFeature,
  getLiteLicenseRequestUrl,
} from "@/modules/ee/license-check/lib/lite-license";
import { Button } from "@/modules/ui/components/button";
import { LiteBadge } from "@/modules/upsell/components/upsell-parts";

interface LiteLicenseTipProps {
  feature: TLiteLicenseFeature;
  title: string;
  description: string;
  layout?: "stacked" | "inline";
  /** Shown between the description and the button, such as how much of a limit is used. */
  children?: ReactNode;
}

/**
 * The free path on a self-hosted instance without a license: the "Free with Lite" badge, what the free
 * key unlocks, and one button to request it. It wins over a paid upsell wherever Lite would do.
 */
export const LiteLicenseTip = ({
  feature,
  title,
  description,
  layout = "stacked",
  children,
}: Readonly<LiteLicenseTipProps>) => {
  const { t } = useTranslation();
  const isInline = layout === "inline";

  const handleClick = () => {
    if (posthog.__loaded) {
      posthog.capture("lite_license_cta_clicked", { feature });
    }
  };

  return (
    <div
      className={cn(
        "flex w-full flex-col",
        isInline
          ? "gap-4 rounded-lg border border-slate-200 bg-white p-4 sm:flex-row sm:items-center"
          : "gap-4"
      )}>
      <div className={cn("flex flex-col items-start gap-2", isInline && "grow")}>
        <LiteBadge />
        <h2 className={cn("font-semibold text-slate-900", isInline ? "text-sm" : "text-xl leading-7")}>
          {title}
        </h2>
        <p className="text-sm leading-6 text-slate-600">{description}</p>
      </div>
      {children}
      <div className="flex flex-col items-start gap-2">
        <Button asChild size={isInline ? "sm" : "default"} className="w-fit shrink-0">
          <Link
            href={getLiteLicenseRequestUrl(feature)}
            target="_blank"
            rel="noopener noreferrer nofollow"
            referrerPolicy="no-referrer"
            onClick={handleClick}>
            {t("common.request_lite_license")}
          </Link>
        </Button>
        {!isInline && <p className="text-xs text-slate-500">{t("common.lite_license_key_by_email")}</p>}
      </div>
    </div>
  );
};
