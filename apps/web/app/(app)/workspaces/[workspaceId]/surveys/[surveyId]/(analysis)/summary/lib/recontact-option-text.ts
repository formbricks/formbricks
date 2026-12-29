import type { TFunction } from "i18next";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getRecontactOption } from "@/modules/survey/editor/lib/recontact-option";

/** The name of a survey's recontact option, as the survey summary page shows it. */
export const getRecontactOptionName = (
  survey: Pick<TSurvey, "displayOption" | "displayIntervalDays">,
  t: TFunction
): string => {
  switch (getRecontactOption(survey)) {
    case "displayAtIntervals":
      return t("workspace.surveys.edit.card_summary.every_n_days_until_they_respond", {
        count: survey.displayIntervalDays ?? 1,
      });
    case "displayMultiple":
      return t("workspace.surveys.edit.until_they_submit_a_response");
    case "respondMultiple":
      return t("workspace.surveys.edit.keep_showing_while_conditions_match");
    case "displaySome":
      return t("workspace.surveys.edit.show_multiple_times");
    default:
      return t("workspace.surveys.edit.show_only_once");
  }
};
