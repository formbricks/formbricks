import { Page } from "playwright";
import { addEmbeddedField } from "@/playwright/utils/embedded-fields";
import { CreateSurveyWithLogicParams } from "@/playwright/utils/mock";
import { createSurveyFromScratch } from "@/playwright/utils/survey-creation";
import { addLogicSurveyQuestions } from "@/playwright/utils/survey-with-logic/questions";
import { addLogicRules } from "@/playwright/utils/survey-with-logic/rules";

/**
 * A survey with a rule on every block, built through the editor (see `survey-with-logic/rules.ts`).
 * Returns the new survey's id; the logic is not saved until the caller saves the survey.
 */
export const createSurveyWithLogic = async (
  page: Page,
  params: CreateSurveyWithLogicParams
): Promise<string> => {
  const surveyId = await createSurveyFromScratch(page);

  // Two calculated fields for the logic below to read and write.
  await addEmbeddedField(page, { name: "score", source: "Calculated", type: "Number" });
  await addEmbeddedField(page, { name: "secret", source: "Calculated", type: "Text" });

  await addLogicSurveyQuestions(page, params);
  await addLogicRules(page, params);

  return surveyId;
};
