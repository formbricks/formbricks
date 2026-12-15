"use client";

import { useSurvey } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/context/survey-context";
import { getSurveyBadgeStatus } from "@/modules/survey/lib/status-change";
import { StatusBadge } from "@/modules/ui/components/survey-status-indicator";

/** The survey's name with its status badge, the summary and responses page title. Follows status changes. */
export const SurveyAnalysisTitle = () => {
  const { survey } = useSurvey();
  return (
    <>
      {survey.name}
      <StatusBadge status={getSurveyBadgeStatus(survey)} size="normal" className="ml-3 align-middle" />
    </>
  );
};
