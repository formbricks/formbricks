"use client";

import Image from "next/image";
import { useTranslation } from "react-i18next";
import { isExternalImageSrc } from "@/lib/image-hosts";

const FORMBRICKS_FAVICON = "/favicon/favicon-32x32.png";

interface BrowserTabTitleProps {
  isAppSurvey: boolean;
  /** The link survey's tab: its title and the kit's favicon, Formbricks' when `null`. */
  browserTab?: { title: string; faviconUrl: string | null };
}

/**
 * What the preview window bar says: "Your web app" for an app survey; for a link survey its browser tab
 * (favicon and title, ENG-7667) when given, else "Preview".
 */
export const BrowserTabTitle = ({ isAppSurvey, browserTab }: Readonly<BrowserTabTitleProps>) => {
  const { t } = useTranslation();

  if (isAppSurvey) return <p>{t("workspace.surveys.edit.your_web_app")}</p>;
  if (!browserTab) return <p>{t("common.preview")}</p>;

  return (
    <p className="flex min-w-0 items-center gap-2 font-sans text-slate-600">
      <Image
        src={browserTab.faviconUrl ?? FORMBRICKS_FAVICON}
        alt=""
        width={16}
        height={16}
        unoptimized={isExternalImageSrc(browserTab.faviconUrl)}
        className="size-4 shrink-0 object-contain"
      />
      <span className="truncate">{browserTab.title}</span>
    </p>
  );
};
