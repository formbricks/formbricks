"use client";

import { ArrowUpRight } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { TLogo } from "@formbricks/types/styling";
import { isSafeThemeColor } from "@formbricks/types/styling-values";
import { cn } from "@/lib/cn";
import { isExternalImageSrc } from "@/lib/image-hosts";
import { type TLogoAlign, getLogoOverlayClassName } from "@/modules/brand-kits/lib/logo-placement";

interface ClientLogoProps {
  workspaceLogo: TLogo | null | undefined;
  workspaceId: string;
  surveyLogo?: TLogo | null;
  previewSurvey?: boolean;
  position?: "overlay" | "inline";
  dir?: "ltr" | "rtl" | "auto";
  /** Where along the top edge the overlay sits, from the brand kit's logo placement (ENG-7668). */
  align?: TLogoAlign;
  /**
   * Render the logo without its own interactive links. Use this when the logo is wrapped
   * in a clickable parent (e.g. a button) to avoid nesting interactive elements.
   */
  disableLinks?: boolean;
}

export const ClientLogo = ({
  workspaceLogo,
  workspaceId,
  surveyLogo,
  previewSurvey = false,
  position = "overlay",
  dir = "auto",
  align = "start",
  disableLinks = false,
}: Readonly<ClientLogoProps>) => {
  const { t } = useTranslation();
  const logoToUse = surveyLogo?.url ? surveyLogo : workspaceLogo;
  const lookSettingsHref = `/workspaces/${workspaceId}/settings/workspace/look`;

  const positionClasses = position === "overlay" && !previewSurvey ? getLogoOverlayClassName(align, dir) : "";

  // Shown when there is no logo to render.
  const addLogoPlaceholder = disableLinks ? (
    <span className="rounded-md border border-dashed border-slate-400 bg-slate-200 px-6 py-3 text-xs whitespace-nowrap text-slate-900 opacity-50 backdrop-blur-xs">
      {t("common.add_logo")}
    </span>
  ) : (
    <Link
      href={lookSettingsHref}
      className="rounded-md border border-dashed border-slate-400 bg-slate-200 px-6 py-3 text-xs whitespace-nowrap text-slate-900 opacity-50 backdrop-blur-xs hover:cursor-pointer hover:border-slate-600"
      target="_blank">
      {t("common.add_logo")}
    </Link>
  );

  return (
    <div
      className={cn(
        positionClasses,
        position === "overlay" ? "absolute z-0" : "relative",
        "group rounded-lg"
      )}
      // Server-rendered into a style attribute, so a stored value that is not a color (legacy rows
      // predate the write-side check) is dropped rather than able to add declarations (ENG-2950).
      style={{ backgroundColor: isSafeThemeColor(logoToUse?.bgColor) ? logoToUse?.bgColor : undefined }}>
      {previewSurvey && !disableLinks && (
        <Link
          href={lookSettingsHref}
          className="group/link absolute h-full w-full hover:cursor-pointer"
          target="_blank"
          aria-label={t("workspace.surveys.edit.logo_settings")}>
          <ArrowUpRight
            size={24}
            className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 transform rounded-md bg-white/80 p-0.5 text-slate-700 opacity-0 transition-all duration-200 ease-in-out group-hover/link:opacity-100"
          />
        </Link>
      )}
      {logoToUse?.url ? (
        <Image
          src={logoToUse?.url}
          className={cn(
            previewSurvey ? "max-h-12" : "max-h-16 md:max-h-20",
            "w-auto max-w-40 object-contain p-1 md:max-w-56"
          )}
          width={256}
          height={64}
          alt={t("workspace.surveys.edit.company_logo")}
          unoptimized={isExternalImageSrc(logoToUse?.url)}
        />
      ) : (
        addLogoPlaceholder
      )}
    </div>
  );
};
