"use client";

import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { useSurvey } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/context/survey-context";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";

const getSurveyClosedText = (survey: Pick<TSurvey, "status" | "publishOn">, t: TFunction): string | null => {
  switch (survey.status) {
    case "inProgress":
      return null;
    case "draft":
      return t("workspace.surveys.distributions.survey_closed_draft");
    case "completed":
      return t("workspace.surveys.distributions.survey_closed_completed");
    case "paused":
      return survey.publishOn
        ? t("workspace.surveys.distributions.survey_closed_scheduled")
        : t("workspace.surveys.distributions.survey_closed_paused");
  }
  throw new Error("Unhandled survey status", { cause: survey.status satisfies never });
};

/**
 * Says that no distribution takes answers because the survey itself doesn't, whatever their own status
 * says. Nothing while the survey is running.
 */
export const SurveyClosedNote = () => {
  const { t } = useTranslation();
  const { survey } = useSurvey();
  const text = getSurveyClosedText(survey, t);
  if (!text) return null;
  return (
    <Alert variant="warning" alertRole="status">
      <AlertDescription>{text}</AlertDescription>
    </Alert>
  );
};
