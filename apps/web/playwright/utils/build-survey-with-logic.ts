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
  const t0 = Date.now();
  const surveyId = await createSurveyFromScratch(page);
  console.log("TIMING created", Date.now() - t0);

  // Two calculated fields for the logic below to read and write.
  await addEmbeddedField(page, { name: "score", source: "Calculated", type: "Number" });
  await addEmbeddedField(page, { name: "secret", source: "Calculated", type: "Text" });

  console.log("TIMING fields", Date.now() - t0);
  await addLogicSurveyQuestions(page, params);
  console.log("TIMING questions", Date.now() - t0);
  await addLogicRules(page, params);
  console.log("TIMING rules", Date.now() - t0);

  return surveyId;
};
