"use client";

import { CopyIcon } from "lucide-react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { copyToClipboard } from "@/lib/utils/clipboard";
import { Button } from "@/modules/ui/components/button";
import { Input } from "@/modules/ui/components/input";

/** A distribution's address with its Copy button. Read-only members copy it too. */
export const DistributionLink = ({ link }: Readonly<{ link: string }>) => {
  const { t } = useTranslation();

  const copy = async () => {
    if (await copyToClipboard(link)) toast.success(t("common.copied_to_clipboard"));
    else toast.error(t("common.failed_to_copy_to_clipboard"));
  };

  return (
    <div className="flex max-w-3xl items-center gap-2">
      <Input
        data-testid="distribution-link-input"
        className="h-9 w-full rounded-lg bg-white text-ellipsis text-slate-800 caret-transparent"
        value={link}
        readOnly
        aria-label={t("workspace.surveys.distributions.link_label")}
      />
      <Button variant="secondary" onClick={() => void copy()}>
        {t("common.copy")}
        <CopyIcon />
      </Button>
    </div>
  );
};
