"use client";

import { CopyIcon } from "lucide-react";
import type { ReactNode } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { copyToClipboard } from "@/lib/utils/clipboard";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { CodeBlock } from "@/modules/ui/components/code-block";
import type { TDistribution } from "../../lib/api-client";

/** An embed's HTML to paste, with Copy code. Read-only members copy it too. */
export const EmbedCode = ({ code, className }: Readonly<{ code: string; className?: string }>) => {
  const { t } = useTranslation();

  const copy = async () => {
    if (await copyToClipboard(code))
      toast.success(t("workspace.surveys.distributions.editor.embed_code_copied"));
    else toast.error(t("common.failed_to_copy_to_clipboard"));
  };

  return (
    <div className="space-y-4">
      <CodeBlock language="html" customEditorClass={className} noMargin>
        {code}
      </CodeBlock>
      <Button onClick={() => void copy()} disabled={code === ""}>
        {t("common.copy_code")}
        <CopyIcon />
      </Button>
    </div>
  );
};

/**
 * The white card holding an embed's preview and its code (mock screens 11 and 11b). While the embed isn't live
 * (draft, paused, archived), a note above it says that people can't answer through it.
 */
export const EmbedCard = ({
  status,
  children,
}: Readonly<{ status: TDistribution["status"]; children: ReactNode }>) => {
  const { t } = useTranslation();
  return (
    <div className="space-y-4">
      {status !== "active" && (
        <Alert variant="info" alertRole="status">
          <AlertDescription>
            {status === "draft"
              ? t("workspace.surveys.distributions.draft_note")
              : t("workspace.surveys.distributions.editor.embed_not_live")}
          </AlertDescription>
        </Alert>
      )}
      <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
        {children}
      </section>
    </div>
  );
};
