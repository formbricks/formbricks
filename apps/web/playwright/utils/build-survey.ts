import { expect } from "@playwright/test";
import { Page } from "playwright";
import { uploadImageChoicesForPictureSelection } from "@/playwright/utils/file-uploads";
import { CreateSurveyParams } from "@/playwright/utils/mock";
import { createSurveyFromScratch } from "@/playwright/utils/survey-creation";
import {
  addDescription,
  addElement,
  addOtherChoice,
  fillChoiceOptions,
  fillMatrixLabels,
  fillRichTextEditor,
} from "@/playwright/utils/survey-editor";

/**
 * Builds a survey in the editor: the welcome card and five element types whose editor forms carry
 * something of their own — a description and placeholder (open text), an "Other" option (single
 * select, ranking), uploaded images with alt text (picture selection), rows and columns (matrix).
 * Every other element type is answered on a seeded survey instead (`survey-answering.spec.ts`), so this stays
 * the editor's journey rather than one form per type. Returns the new survey's id.
 */
export const createSurvey = async (page: Page, params: CreateSurveyParams): Promise<string> => {
  const surveyId = await createSurveyFromScratch(page);

  // Welcome Card
  await expect(page.locator("#welcome-toggle")).toBeVisible();
  await page.getByText("Welcome Card").click();
  await page.locator("#welcome-toggle").check();
  await fillRichTextEditor(page, "Note*", params.welcomeCard.headline);
  await fillRichTextEditor(page, "Welcome message", params.welcomeCard.description);
  await page.getByText("Welcome CardOn").click();

  // Open Text Question
  await page.getByRole("main").getByText("What would you like to know?").click();
  await fillRichTextEditor(page, "Question*", params.openTextQuestion.question);
  await addDescription(page);
  await fillRichTextEditor(page, "Description", params.openTextQuestion.description);
  await page.getByLabel("Placeholder").fill(params.openTextQuestion.placeholder);
  await page.locator("h3").filter({ hasText: params.openTextQuestion.question }).click();

  // Single Select Question
  await addElement(page, "Single-Select");
  await fillRichTextEditor(page, "Question*", params.singleSelectQuestion.question);
  await addDescription(page);
  await fillRichTextEditor(page, "Description", params.singleSelectQuestion.description);
  // "Other" is added before the labels are filled: the add rebuilds the choice array and would
  // otherwise wipe whatever had just been typed into Option 1/2.
  await addOtherChoice(page);
  await fillChoiceOptions(page, params.singleSelectQuestion.options);

  // Picture Select Question
  await addElement(page, "Picture selection");
  await fillRichTextEditor(page, "Question*", params.pictureSelectQuestion.question);
  await uploadImageChoicesForPictureSelection(page);
  await page.getByRole("button", { name: "Image alt text, choice 1", exact: true }).click();
  const altTextDialog = page.getByRole("dialog", { name: "Add alt text" });
  await altTextDialog
    .getByLabel("Image alt text, choice 1", { exact: true })
    .fill(params.pictureSelectQuestion.firstChoiceAltText);
  await altTextDialog.getByRole("button", { name: "Done" }).click();
  await expect(altTextDialog).toBeHidden();

  // Matrix Question
  await addElement(page, "Matrix");
  await fillRichTextEditor(page, "Question*", params.matrix.question);
  await fillMatrixLabels(page, "row", params.matrix.rows);
  await fillMatrixLabels(page, "column", params.matrix.columns);

  // Ranking Question, with an "Other" option respondents can rank and describe
  await addElement(page, "Ranking");
  await fillRichTextEditor(page, "Question*", params.ranking.question);
  await fillChoiceOptions(page, params.ranking.choices);
  await page.getByRole("button", { name: "Add “Other”" }).click();

  return surveyId;
};
