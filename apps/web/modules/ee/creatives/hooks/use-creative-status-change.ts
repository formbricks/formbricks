"use client";

import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import type { TCreativeStatus } from "../lib/display-status";
import { getPopupTakedownKind } from "../lib/popup-takedown";
import {
  type TStatusChangeMessage,
  type TSummaryStatus,
  getStatusChangeMessage,
  getStatusChangeOutcome,
} from "../lib/summary";
import { useUpdateCreative } from "./use-creative-editor";
import { useCreativeStatusReasonText } from "./use-creative-status-reason-text";
import { usePopupTakedown } from "./use-popup-takedown";

/**
 * An author's manual status change (the summary's and the editor's status menu, the list's row menu, the
 * editor's Resume), told the same way everywhere: a confirmation when the creative now shows what was
 * picked, or why it doesn't (its survey isn't active, its schedule has ended). Pausing or closing a
 * Pop-up that creatives open asks first (`takedown`, rendered as `PopupTakedownDialog` by the caller).
 */
export const useCreativeStatusChange = ({
  workspaceId,
  id: creativeId,
  type,
}: Readonly<{ workspaceId: string; id: string; type: string }>) => {
  const { t } = useTranslation();
  const update = useUpdateCreative(creativeId);
  const reasons = useCreativeStatusReasonText();
  const takedown = usePopupTakedown({ workspaceId, creativeId, type, isSubmitting: update.isPending });

  const messages: Record<TStatusChangeMessage, string> = {
    active: t("workspace.creatives.summary.toast_active"),
    resumed: t("workspace.creatives.summary.toast_resumed"),
    reopened: t("workspace.creatives.summary.toast_reopened"),
    scheduled: t("workspace.creatives.summary.toast_scheduled"),
    paused: t("workspace.creatives.summary.toast_paused"),
    closed: t("workspace.creatives.summary.toast_closed"),
    scheduleEnded: t("workspace.creatives.summary.toast_kept_closed"),
    surveyNotActive: t("workspace.creatives.summary.toast_waiting_for_survey"),
    popupNotActive: t("workspace.creatives.summary.toast_waiting_for_popup"),
    destinationMissing: reasons.destinationMissing,
    actionMissing: reasons.actionMissing,
  };

  /** `from` is the author's status before the change, for the toast's verb. */
  const runStatusChange = (status: TSummaryStatus, from?: TCreativeStatus) =>
    update.mutate(
      { status },
      {
        onSuccess: (updated) => {
          const outcome = getStatusChangeOutcome(status, updated);
          const message = messages[getStatusChangeMessage(outcome, from)];
          if (outcome.kind === "success") toast.success(message);
          else toast(message, { duration: 6000 });
        },
        onError: (error) =>
          toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again"))),
      }
    );

  const changeStatus = (status: TSummaryStatus, from?: TCreativeStatus): void => {
    void takedown.confirmTakedown(getPopupTakedownKind(status), () => runStatusChange(status, from));
  };

  return {
    changeStatus,
    isPending: update.isPending,
    /** Asks first when archiving a Pop-up takes down its openers; runs `run` once confirmed. */
    confirmArchive: (run: () => void) => void takedown.confirmTakedown("archive", run),
    takedownDialog: takedown.dialog,
  };
};
