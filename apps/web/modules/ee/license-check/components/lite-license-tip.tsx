"use client";

import { CheckIcon } from "lucide-react";
import Link from "next/link";
import posthog from "posthog-js";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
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
  /** Shown between the title and the description, such as how much of a limit is used. */
  children?: ReactNode;
  /** What the free key adds, as a checklist under the description. */
  benefits?: readonly string[];
  /** A quiet link beside the button, such as the License page to compare licenses. */
  secondaryLink?: { readonly href: string; readonly label: string };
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
  benefits,
  secondaryLink,
}: Readonly<LiteLicenseTipProps>) => {
  const { t } = useTranslation();
  const isInline = layout === "inline";

  const handleClick = () => {
    if (posthog.__loaded) {
      posthog.capture("lite_license_cta_clicked", { feature });
    }
  };

  const requestButton = (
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
  );

  if (isInline) {
    return (
      <div className="flex w-full flex-col gap-4 rounded-lg border border-slate-200 bg-white p-4 sm:flex-row sm:items-center">
        <div className="flex grow flex-col items-start gap-2">
          <LiteBadge />
          <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
          <p className="text-sm text-slate-600">{description}</p>
        </div>
        {requestButton}
      </div>
    );
  }

  return (
    <div className="flex w-full flex-col gap-5">
      <div className="flex flex-col items-start gap-3">
        <LiteBadge />
        <h2 className="text-xl leading-7 font-semibold text-slate-900">{title}</h2>
      </div>
      {children}
      <div className="flex flex-col gap-3">
        <p className="text-sm leading-6 text-slate-600">{description}</p>
        {benefits && benefits.length > 0 && (
          <ul className="flex flex-col gap-2">
            {benefits.map((benefit) => (
              <li key={benefit} className="flex items-start gap-2 text-sm text-slate-700">
                <CheckIcon className="mt-0.5 size-4 shrink-0 text-teal-700" aria-hidden="true" />
                {benefit}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-col items-start gap-3">
        <div className="flex flex-wrap items-center gap-5">
          {requestButton}
          {secondaryLink && (
            <Link
              href={secondaryLink.href}
              className="text-sm font-medium text-teal-700 underline-offset-4 hover:underline">
              {secondaryLink.label}
            </Link>
          )}
        </div>
        <p className="text-xs text-slate-500">{t("common.lite_license_key_by_email")}</p>
      </div>
    </div>
  );
};
