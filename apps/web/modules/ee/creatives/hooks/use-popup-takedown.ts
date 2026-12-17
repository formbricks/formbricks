"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import type { TPopupTakedownDialogProps } from "../components/popup-takedown-dialog";
import { popupOpenersQuery } from "../lib/popup-opener-api";
import { type TPopupTakedownKind, type TPopupTakedownPlan, planPopupTakedown } from "../lib/popup-takedown";

/**
 * Asks before a Pop-up's pause, close or archive takes down the creatives that open it
 * (`PopupTakedownDialog`), reading them fresh with `GET /api/v3/creatives?popupId=`. Any other change,
 * or a Pop-up no creative opens, runs at once.
 */
export const usePopupTakedown = ({
  workspaceId,
  creativeId,
  type,
  isSubmitting,
}: Readonly<{ workspaceId: string; creativeId: string; type: string; isSubmitting: boolean }>) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<{ plan: TPopupTakedownPlan; run: () => void } | null>(null);
  const [isOpen, setIsOpen] = useState(false);

  const confirmTakedown = async (kind: TPopupTakedownKind | null, run: () => void): Promise<void> => {
    if (type !== "popup" || !kind) {
      run();
      return;
    }
    let plan: TPopupTakedownPlan | null;
    try {
      const openers = await queryClient.fetchQuery(popupOpenersQuery({ workspaceId, popupId: creativeId }));
      plan = planPopupTakedown({ type, kind, openers });
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
      return;
    }
    if (!plan) {
      run();
      return;
    }
    setPending({ plan, run });
    setIsOpen(true);
  };

  const dialog: TPopupTakedownDialogProps = {
    plan: pending?.plan ?? null,
    open: isOpen,
    setOpen: setIsOpen,
    isSubmitting,
    onConfirm: () => {
      setIsOpen(false);
      pending?.run();
    },
  };

  return { confirmTakedown, dialog };
};
