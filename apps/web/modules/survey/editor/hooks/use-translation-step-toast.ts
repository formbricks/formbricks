"use client";

import { useCallback, useRef } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { getTranslationStepMessage } from "@/modules/survey/multi-language-surveys/lib/translation-step";
import { actionToast } from "@/modules/ui/components/action-toast";
import type { TAppliedStep } from "./use-survey-editor-history";

/** Says what undoing or redoing a dialog session or an AI translation run changed, with Redo after an undo. */
export const useTranslationStepToast = (locale: string) => {
  const { t } = useTranslation();
  const shown = useRef<string | undefined>(undefined);

  return useCallback(
    ({ isGroup, redo, ...step }: TAppliedStep) => {
      // The last toast's Redo would now redo another step.
      if (shown.current) toast.dismiss(shown.current);
      const message = isGroup ? getTranslationStepMessage(step, t, locale) : null;
      if (!message) shown.current = undefined;
      else if (step.action === "redo") shown.current = toast.success(message);
      else {
        shown.current = actionToast.success(message, { action: { label: t("common.redo"), onClick: redo } });
      }
    },
    [locale, t]
  );
};
