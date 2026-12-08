"use client";

import Image from "next/image";
import { useTranslation } from "react-i18next";
import { TLogo } from "@formbricks/types/styling";
import { isSafeThemeColor } from "@formbricks/types/styling-values";
import { cn } from "@/lib/cn";
import { isExternalImageSrc } from "@/lib/image-hosts";
import { type TLogoAlign, getLogoOverlayClassName } from "@/modules/brand-kits/lib/logo-placement";

interface ClientLogoProps {
  workspaceLogo: TLogo | null | undefined;
  surveyLogo?: TLogo | null;
  previewSurvey?: boolean;
  position?: "overlay" | "inline";
  dir?: "ltr" | "rtl" | "auto";
  /** Where along the top edge the overlay sits, from the brand kit's logo placement (ENG-7668). */
  align?: TLogoAlign;
}

export const ClientLogo = ({
  workspaceLogo,
  surveyLogo,
  previewSurvey = false,
  position = "overlay",
  dir = "auto",
  align = "start",
}: Readonly<ClientLogoProps>) => {
  const { t } = useTranslation();
  const logoToUse = surveyLogo?.url ? surveyLogo : workspaceLogo;

  const positionClasses = position === "overlay" && !previewSurvey ? getLogoOverlayClassName(align, dir) : "";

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
        <span className="rounded-md border border-dashed border-slate-400 bg-slate-200 px-6 py-3 text-xs whitespace-nowrap text-slate-900 opacity-50 backdrop-blur-xs">
          {t("common.add_logo")}
        </span>
      )}
    </div>
  );
};
