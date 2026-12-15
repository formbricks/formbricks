"use client";

import { useMemo, useState } from "react";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { useEditorIssues } from "@/modules/survey/editor/components/editor-issues-context";
import { type TSettingsCardId, getSettingsCardIssues } from "@/modules/survey/editor/lib/settings-cards";
import type { TEditorIssue } from "@/modules/survey/editor/lib/validation-issues";

/** The issues a refused save or publish put on one Settings card; they follow the survey as it is edited. */
export const useSettingsCardIssues = (card: TSettingsCardId): TEditorIssue[] => {
  const issues = useEditorIssues();
  return useMemo(() => getSettingsCardIssues(issues, card), [issues, card]);
};

/**
 * A Settings card's open state, adjusted during render: a problem appearing on the card opens it again if it
 * was folded, so what to fix is in view when a save or publish is refused. The tab mounts its cards afresh,
 * so a card mounting with a problem opens too. A card that only applies to app surveys passes `surveyType`:
 * switching to a link survey folds it.
 */
export const useSettingsCardOpen = (
  initialOpen: boolean,
  hasProblem: boolean,
  surveyType?: TSurvey["type"]
) => {
  const [open, setOpen] = useState(initialOpen || hasProblem);
  const [hadProblem, setHadProblem] = useState(hasProblem);
  if (hasProblem !== hadProblem) {
    setHadProblem(hasProblem);
    if (hasProblem) setOpen(true);
  }
  const [seenSurveyType, setSeenSurveyType] = useState(surveyType);
  if (surveyType !== seenSurveyType) {
    setSeenSurveyType(surveyType);
    if (surveyType === "link") setOpen(false);
  }
  return [open, setOpen] as const;
};
