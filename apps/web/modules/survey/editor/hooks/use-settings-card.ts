"use client";

import { useMemo, useState } from "react";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  useEditorIssues,
  useEditorValidationPass,
} from "@/modules/survey/editor/components/editor-issues-context";
import { type TSettingsCardId, getSettingsCardIssues } from "@/modules/survey/editor/lib/settings-cards";
import type { TEditorIssue } from "@/modules/survey/editor/lib/validation-issues";

/** The issues a refused save or publish put on one Settings card; they follow the survey as it is edited. */
export const useSettingsCardIssues = (card: TSettingsCardId): TEditorIssue[] => {
  const issues = useEditorIssues();
  return useMemo(() => getSettingsCardIssues(issues, card), [issues, card]);
};

type TSettingsCardProblemState = { hasProblem: boolean; validationPass: number };

/**
 * Whether a Settings card opens again: a problem appears on it, or a new refused attempt finds its problem
 * still there (the author may have folded the card since the last one).
 */
export const shouldReopenSettingsCard = (
  previous: TSettingsCardProblemState,
  next: TSettingsCardProblemState
): boolean => next.hasProblem && (!previous.hasProblem || next.validationPass !== previous.validationPass);

/**
 * A Settings card's open state, adjusted during render: a problem appearing on the card, or every refused
 * save or publish while it has one, opens it again if it was folded, so what to fix is in view. Folding it by
 * hand holds until the next attempt. The tab mounts its cards afresh, so a card mounting with a problem opens
 * too. A card that only applies to app surveys passes `surveyType`: switching to a link survey folds it.
 */
export const useSettingsCardOpen = (
  initialOpen: boolean,
  hasProblem: boolean,
  surveyType?: TSurvey["type"]
) => {
  const validationPass = useEditorValidationPass();
  const [open, setOpen] = useState(initialOpen || hasProblem);
  const [seenProblem, setSeenProblem] = useState<TSettingsCardProblemState>({ hasProblem, validationPass });
  if (hasProblem !== seenProblem.hasProblem || validationPass !== seenProblem.validationPass) {
    setSeenProblem({ hasProblem, validationPass });
    if (shouldReopenSettingsCard(seenProblem, { hasProblem, validationPass })) setOpen(true);
  }
  const [seenSurveyType, setSeenSurveyType] = useState(surveyType);
  if (surveyType !== seenSurveyType) {
    setSeenSurveyType(surveyType);
    if (surveyType === "link") setOpen(false);
  }
  return [open, setOpen] as const;
};
