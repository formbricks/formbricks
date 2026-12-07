import { Page } from "playwright";
import { addEmbeddedField } from "@/playwright/utils/embedded-fields";
import { CreateSurveyWithLogicParams } from "@/playwright/utils/mock";
import { createSurveyFromScratch } from "@/playwright/utils/survey-creation";
import { addLogicSurveyQuestions } from "@/playwright/utils/survey-with-logic/questions";
import { addLogicRulesToBlocks1To6 } from "@/playwright/utils/survey-with-logic/rules-blocks-1-to-6";
import { addLogicRulesToBlocks7To14 } from "@/playwright/utils/survey-with-logic/rules-blocks-7-to-14";

/**
 * A survey with one question of each type and logic on every block, built through the editor.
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
  await addLogicRulesToBlocks1To6(page, params);
  await addLogicRulesToBlocks7To14(page, params);

  return surveyId;
};
