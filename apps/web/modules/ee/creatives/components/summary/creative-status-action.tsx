"use client";

import { CircleCheckIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { StatusActionButton } from "@/modules/ui/components/survey-status-indicator";
import type { TCreativeDisplayStatus, TCreativeStatus } from "../../lib/display-status";
import { type TRowStatusAction, type TSummaryStatus, getRowStatusActions } from "../../lib/summary";

interface CreativeStatusActionProps {
  creative: { status: TCreativeStatus; displayStatus: TCreativeDisplayStatus; archivedAt: string | null };
  disabled?: boolean;
  loading?: boolean;
  /** `sm` in the editor header. */
  size?: "default" | "sm";
  onChange: (status: TSummaryStatus, from: TCreativeStatus) => void;
}

/**
 * The summary's and the editor's status control, as the survey summary's (D3): a button that names the
 * change ("Pause creative", "Resume creative", "Reopen creative", or "Keep paused" while its survey holds it
 * paused), with "Close creative" behind its arrow. The status itself is the badge beside it.
 */
export const CreativeStatusAction = ({
  creative,
  disabled,
  loading,
  size,
  onChange,
}: Readonly<CreativeStatusActionProps>) => {
  const { t } = useTranslation();
  const labels: Record<Exclude<TRowStatusAction["action"], "publish">, string> = {
    pause: t("workspace.creatives.summary.status_action_pause"),
    keepPaused: t("workspace.creatives.status_action_keep_paused"),
    resume: t("workspace.creatives.summary.status_action_resume"),
    reopen: t("workspace.creatives.summary.status_action_reopen"),
    close: t("workspace.creatives.summary.status_action_close"),
  };

  // A draft goes live with the editor's Publish, which checks it first, so it is never offered here.
  const actions = getRowStatusActions(creative).flatMap((item) =>
    item.action === "publish"
      ? []
      : [
          {
            id: item.action,
            label: labels[item.action],
            icon: item.action === "close" ? CircleCheckIcon : undefined,
            onSelect: () => onChange(item.status, creative.status),
          },
        ]
  );

  return <StatusActionButton actions={actions} disabled={disabled} loading={loading} size={size} />;
};
