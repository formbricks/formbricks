"use client";

import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { useAITranslationRun } from "@/modules/translations/hooks/use-ai-translation-run";
import type { TTranslationText } from "@/modules/translations/lib/translation-texts";
import { fillTranslations } from "../lib/translation-texts";

interface UseSurveyTranslationRunInput {
  workspaceId: string;
  defaultLanguageCode: string | undefined;
  texts: readonly TTranslationText[];
  setLocalSurvey: Dispatch<SetStateAction<TSurvey>>;
  /** A manual save or publish is in flight; its response would replace the survey a change applies to. */
  isWritePending: boolean;
  /** While true, every change belongs to one step of the editor's undo history. */
  setIsGrouped: (isGrouped: boolean) => void;
  /** A language whose missing texts an error in the editor's list asks to open. */
  requestedCode: string | null;
  onRequestClosed: () => void;
}

/** The survey's AI translation run and its open Translations dialog, each of which one Undo takes back. */
export const useSurveyTranslationRun = ({
  workspaceId,
  defaultLanguageCode,
  texts,
  setLocalSurvey,
  isWritePending,
  setIsGrouped,
  requestedCode,
  onRequestClosed,
}: UseSurveyTranslationRunInput) => {
  const { t } = useTranslation();
  const run = useAITranslationRun({
    workspaceId,
    defaultLanguageCode,
    texts,
    applyTranslations: (code, results) =>
      setLocalSurvey((current) => fillTranslations(current, code, results, t)),
    canApply: !isWritePending,
  });
  const [pickedCode, setPickedCode] = useState<string | null>(null);
  /** The language the dialog was opened for, or null while it is closed. */
  const openCode = requestedCode ?? pickedCode;
  const closeDialog = () => {
    setPickedCode(null);
    onRequestClosed();
  };

  const isOneStep = openCode !== null || run.isRunning;
  useEffect(() => {
    setIsGrouped(isOneStep);
    return () => setIsGrouped(false);
  }, [isOneStep, setIsGrouped]);

  return { run, openCode, openDialog: setPickedCode, closeDialog };
};
