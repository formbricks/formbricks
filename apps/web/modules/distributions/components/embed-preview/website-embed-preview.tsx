"use client";

import { useTranslation } from "react-i18next";
import { IS_DEVELOPMENT_BUILD } from "@/lib/env-client";
import type { TDistribution } from "../../lib/api-client";
import { getWebsiteEmbedCode, getWebsiteEmbedPreviewSrc } from "../../lib/website-embed";
import { EmbedCard, EmbedCode } from "./embed-code";

const SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox";

/**
 * `next dev` refuses its scripts and live-reload socket to a frame without an origin, so locally the preview
 * would never load. A built app has no such block, and keeps the strict sandbox.
 */
const PREVIEW_SANDBOX = IS_DEVELOPMENT_BUILD ? `${SANDBOX} allow-same-origin` : SANDBOX;

/** A Website embed's preview above the code to paste on a site. */
export const WebsiteEmbedPreview = ({
  link,
  status,
  draftPreviewToken,
}: Readonly<{ link: string; status: TDistribution["status"]; draftPreviewToken: string }>) => {
  const { t } = useTranslation();

  return (
    <EmbedCard status={status}>
      <div className="relative h-[500px] w-full overflow-hidden rounded-lg border border-slate-300 bg-white">
        {/* The preview is our own survey page, so a built app never gives it `allow-same-origin`: with
            scripts, that pair would let it lift its own sandbox. The survey needs scripts to run, forms to
            submit its pages, and popups for links that open a new tab. Its key reloads it when the embed is
            published, since a draft's preview skips the PIN screen a live one shows. */}
        <iframe
          key={status}
          title={t("common.preview")}
          src={getWebsiteEmbedPreviewSrc(link, draftPreviewToken)}
          sandbox={PREVIEW_SANDBOX}
          className="absolute inset-0 h-full w-full border-0"
        />
      </div>
      <EmbedCode code={getWebsiteEmbedCode(link)} />
    </EmbedCard>
  );
};
