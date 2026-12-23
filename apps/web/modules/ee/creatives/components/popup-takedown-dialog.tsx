"use client";

import type { Dispatch, SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import type { TPopupTakedownKind, TPopupTakedownPlan } from "../lib/popup-takedown";
import { CreativeStatusPill } from "./creative-status-pill";

export interface TPopupTakedownDialogProps {
  plan: TPopupTakedownPlan | null;
  open: boolean;
  setOpen: Dispatch<SetStateAction<boolean>>;
  onConfirm: () => void;
  isSubmitting: boolean;
}

/**
 * Confirms pausing, closing or archiving a Pop-up that creatives open, naming every one of them with its
 * status: the ones on the site show as Paused with their Pop-up until it is Active again. The survey side
 * asks the same way (`SurveyStatusChangeDialog`).
 */
export const PopupTakedownDialog = ({
  plan,
  open,
  setOpen,
  onConfirm,
  isSubmitting,
}: Readonly<TPopupTakedownDialogProps>) => {
  const { t } = useTranslation();
  const kind: TPopupTakedownKind = plan?.kind ?? "pause";
  const copy: Record<TPopupTakedownKind, { title: string; intro: string; button: string }> = {
    pause: {
      title: t("workspace.creatives.popup.takedown_pause_title"),
      intro: t("workspace.creatives.popup.takedown_pause_intro"),
      button: t("workspace.creatives.popup.takedown_pause_button"),
    },
    close: {
      title: t("workspace.creatives.popup.takedown_close_title"),
      intro: t("workspace.creatives.popup.takedown_close_intro"),
      button: t("workspace.creatives.popup.takedown_close_button"),
    },
    archive: {
      title: t("workspace.creatives.popup.takedown_archive_title"),
      intro: t("workspace.creatives.popup.takedown_archive_intro"),
      button: t("workspace.creatives.popup.takedown_archive_button"),
    },
  };

  return (
    <ConfirmationModal
      open={open}
      setOpen={setOpen}
      title={copy[kind].title}
      description={
        plan?.isOpenerListUnknown ? t("workspace.creatives.popup.takedown_openers_unknown") : copy[kind].intro
      }
      body={
        plan?.isOpenerListUnknown ? null : (
          <ul className="space-y-1 text-sm whitespace-normal text-slate-700">
            {plan?.openers.map((opener) => (
              <li key={opener.id} className="flex items-center justify-between gap-3">
                <span className="min-w-0 truncate">{opener.name}</span>
                <CreativeStatusPill state={opener.state} />
              </li>
            ))}
          </ul>
        )
      }
      buttonText={copy[kind].button}
      buttonVariant="default"
      buttonLoading={isSubmitting}
      onConfirm={onConfirm}
    />
  );
};
