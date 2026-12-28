import { TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { toFormFieldPath } from "@formbricks/types/surveys/form-fields";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getTextContent } from "@formbricks/types/surveys/validation";
import { getLocalizedValue } from "@/lib/i18n/utils";
import { getFormFieldLabel } from "@/lib/response/form-fields";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import { getEffectiveVisibility } from "@/lib/survey/visibility/policy";
import { recallToHeadline } from "@/lib/utils/recall";
import { TUnifySurvey, TUnifySurveyElement } from "./types";

const getElementHeadline = (element: TSurveyElement, survey: TSurvey): string => {
  return (
    getTextContent(
      getLocalizedValue(recallToHeadline(element.headline, survey, false, "default"), "default")
    ) || "Untitled"
  );
};

const mapSurveyStatus = (status: string): TUnifySurvey["status"] => {
  switch (status) {
    case "inProgress":
      return "active";
    case "paused":
      return "paused";
    case "draft":
      return "draft";
    case "completed":
      return "completed";
    default:
      return "draft";
  }
};

export const transformToUnifySurvey = (survey: TSurvey): TUnifySurvey => {
  const elements = getElementsFromBlocks(survey.blocks);

  const unifySurveyElements: TUnifySurveyElement[] = elements
    .filter((el) => el.type !== TSurveyElementTypeEnum.CTA)
    .flatMap((el): TUnifySurveyElement[] => {
      const headline = getElementHeadline(el, survey);
      // A form is mapped field by field, so each field is listed on its own.
      if (el.type === TSurveyElementTypeEnum.FormFields) {
        return el.fields.map((field) => ({
          id: toFormFieldPath(el.id, field.id),
          type: el.type,
          headline: `${headline} - ${getFormFieldLabel(field)}`,
          required: field.required,
        }));
      }
      return [{ id: el.id, type: el.type, headline, required: el.required ?? false }];
    });

  return {
    id: survey.id,
    name: survey.name,
    status: mapSurveyStatus(survey.status),
    elements: unifySurveyElements,
    createdAt: survey.createdAt,
    // What is enforced, not the stored flag: a grant still settling keeps the survey restricted.
    visibility: getEffectiveVisibility(survey),
  };
};
