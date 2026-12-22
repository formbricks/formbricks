"use client";

import { CopyIcon } from "lucide-react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { copyToClipboard } from "@/lib/utils/clipboard";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { CodeBlock } from "@/modules/ui/components/code-block";

/** An embed's HTML to paste, with Copy code. Read-only members copy it too. */
export const EmbedCode = ({ code, className }: Readonly<{ code: string; className?: string }>) => {
  const { t } = useTranslation();

  const copy = async () => {
    if (await copyToClipboard(code))
      toast.success(t("workspace.surveys.distributions.editor.embed_code_copied"));
    else toast.error(t("common.failed_to_copy_to_clipboard"));
  };

  return (
    <div className="space-y-3">
      <CodeBlock language="html" customCodeClass={className} showCopyToClipboard={false} noMargin>
        {code}
      </CodeBlock>
      <Button variant="secondary" size="sm" onClick={() => void copy()} disabled={code === ""}>
        {t("common.copy_code")}
        <CopyIcon />
      </Button>
    </div>
  );
};

/** Says why the embed's link answers with the paused screen while it isn't live (draft, paused, archived). */
export const EmbedNotLiveNote = () => {
  const { t } = useTranslation();
  return (
    <Alert variant="info" size="small" alertRole="status">
      <AlertDescription>{t("workspace.surveys.distributions.editor.embed_not_live")}</AlertDescription>
    </Alert>
  );
};
