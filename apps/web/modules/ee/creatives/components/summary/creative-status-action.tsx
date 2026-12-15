"use client";

import { CircleCheckIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StatusActionButton } from "@/modules/ui/components/survey-status-indicator";
import type { TCreativeDisplayStatus, TCreativeStatus } from "../../lib/display-status";
import {
  type TRowStatusAction,
  type TSummaryStatus,
  getRowStatusActions,
  isWaitingForStart,
} from "../../lib/summary";

interface CreativeStatusActionProps {
  creative: {
    status: TCreativeStatus;
    displayStatus: TCreativeDisplayStatus;
    archivedAt: string | null;
    schedule: { startAt: string | null };
  };
  disabled?: boolean;
  loading?: boolean;
  /** `sm` in the editor header. */
  size?: "default" | "sm";
  onChange: (status: TSummaryStatus, from: TCreativeStatus) => void;
}

/**
 * The summary's and the editor's status control, as the survey summary's: a button that names the change
 * ("Pause creative", "Resume creative", "Reopen creative", or "Keep paused" while its survey holds it
 * paused), with "Close creative" behind its arrow. While its start is still ahead, turning it on only
 * schedules it, so Resume and Reopen read "Schedule creative". The status itself is the badge beside it.
 */
export const CreativeStatusAction = ({
  creative,
  disabled,
  loading,
  size,
  onChange,
}: Readonly<CreativeStatusActionProps>) => {
  const { t } = useTranslation();
  // Read once on mount, so the label holds still across renders.
  const [now] = useState(() => new Date());
  const turnOnLabel = isWaitingForStart(creative.schedule, now)
    ? t("workspace.creatives.summary.status_action_schedule")
    : undefined;
  const labels: Record<Exclude<TRowStatusAction["action"], "publish">, string> = {
    pause: t("workspace.creatives.summary.status_action_pause"),
    keepPaused: t("workspace.creatives.status_action_keep_paused"),
    resume: turnOnLabel ?? t("workspace.creatives.summary.status_action_resume"),
    reopen: turnOnLabel ?? t("workspace.creatives.summary.status_action_reopen"),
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
