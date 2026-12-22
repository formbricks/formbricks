"use client";

import { useTranslation } from "react-i18next";
import { getWebsiteEmbedCode, getWebsiteEmbedPreviewSrc } from "../../lib/website-embed";
import { EmbedCode, EmbedNotLiveNote } from "./embed-code";

/** A Website embed's preview above the code to paste on a site. */
export const WebsiteEmbedPreview = ({ link, isLive }: Readonly<{ link: string; isLive: boolean }>) => {
  const { t } = useTranslation();

  return (
    <div className="space-y-4">
      {!isLive && <EmbedNotLiveNote />}
      <div className="relative h-[500px] w-full overflow-hidden rounded-lg border border-slate-300 bg-white">
        {/* The preview is our own survey page, so it never gets `allow-same-origin`: with scripts, that
            pair would let it lift its own sandbox. The survey needs scripts to run, forms to submit
            its pages, and popups for links that open a new tab. Its key reloads it when the embed goes
            live or stops, since the page it shows (the survey, or "not open yet") depends on that. */}
        <iframe
          key={isLive ? "live" : "not-live"}
          title={t("common.preview")}
          src={getWebsiteEmbedPreviewSrc(link)}
          sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
          className="absolute inset-0 h-full w-full border-0"
        />
      </div>
      <EmbedCode code={getWebsiteEmbedCode(link)} />
    </div>
  );
};
