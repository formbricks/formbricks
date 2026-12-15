"use client";

import { CopyIcon } from "lucide-react";
import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { copyToClipboard } from "@/lib/utils/clipboard";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";
import { Button } from "@/modules/ui/components/button";
import { CodeBlock } from "@/modules/ui/components/code-block";

interface WebsiteEmbedTabProps {
  readonly surveyUrl: string;
}

export const WebsiteEmbedTab = ({ surveyUrl }: WebsiteEmbedTabProps) => {
  const [embedModeEnabled, setEmbedModeEnabled] = useState(false);
  const { t } = useTranslation();

  const separator = surveyUrl.includes("?") ? "&" : "?";

  const iframeSrc = embedModeEnabled ? `${surveyUrl}${separator}embed=true` : surveyUrl;

  const iframeCode = `<div style="position: relative; height:80dvh; overflow:auto;">
  <iframe
    src="${iframeSrc}"
    frameborder="0" style="position: absolute; left:0; top:0; width:100%; height:100%; border:0;">
  </iframe>
</div>`;

  const previewSrc = `${iframeSrc}${iframeSrc.includes("?") ? "&" : "?"}preview=true`;

  return (
    <>
      <CodeBlock language="html" noMargin>
        {iframeCode}
      </CodeBlock>

      <AdvancedOptionToggle
        htmlId="enableEmbedMode"
        isChecked={embedModeEnabled}
        onToggle={setEmbedModeEnabled}
        title={t("workspace.surveys.share.embed_on_website.embed_mode")}
        description={t("workspace.surveys.share.embed_on_website.embed_mode_description")}
        customContainerClass="pl-1 pr-0 py-0"
      />
      <Button
        className="self-start"
        title={t("common.copy_code")}
        aria-label={t("common.copy_code")}
        onClick={async () => {
          if (await copyToClipboard(iframeCode)) {
            toast.success(t("workspace.surveys.share.embed_on_website.embed_code_copied_to_clipboard"));
          } else {
            toast.error(t("common.failed_to_copy_to_clipboard"));
          }
        }}>
        {t("common.copy_code")}
        <CopyIcon />
      </Button>

      <p className="text-base font-medium text-slate-800">{t("common.preview")}</p>
      <div className="relative h-[500px] w-full overflow-hidden rounded-lg border border-slate-300">
        {/* The preview is our own survey page, so it never gets `allow-same-origin`: with scripts, that
            pair would let it lift its own sandbox. The survey needs scripts to run, forms to submit
            its pages, and popups for links that open a new tab. */}
        <iframe
          title={t("common.preview")}
          src={previewSrc}
          sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
          className="absolute inset-0 h-full w-full border-0"
        />
      </div>
    </>
  );
};
