import { Page } from "playwright";
import { CreateSurveyWithLogicParams } from "@/playwright/utils/mock";
import {
  addElement,
  addOtherChoice,
  fillChoiceOptions,
  fillMatrixLabels,
  fillRichTextEditor,
} from "@/playwright/utils/survey-editor";

/**
 * The questions the logic reads: one of each type whose conditions the rule editor offers something
 * of its own for (text, choice lists, a number scale, matrix rows, clicks, dates). Descriptions,
 * placeholders and the welcome card are the authoring test's (`build-survey.ts`), not repeated here.
 */
export const addLogicSurveyQuestions = async (page: Page, params: CreateSurveyWithLogicParams) => {
  // Open Text Question (the one "Start from scratch" creates)
  await page.getByRole("main").getByText("What would you like to know?").click();
  await fillRichTextEditor(page, "Question*", params.openTextQuestion.question);

  // Single Select Question
  await addElement(page, "Single-Select");
  await fillRichTextEditor(page, "Question*", params.singleSelectQuestion.question);
  // "Other" is added before the labels are filled: the add rebuilds the choice array and would
  // otherwise wipe whatever had just been typed into Option 1/2.
  await addOtherChoice(page);
  await fillChoiceOptions(page, params.singleSelectQuestion.options);

  // Multi Select Question
  await addElement(page, "Multi-Select", { exact: true });
  await fillRichTextEditor(page, "Question*", params.multiSelectQuestion.question);
  await fillChoiceOptions(page, params.multiSelectQuestion.options);

  // Rating Question
  await addElement(page, "Rating");
  await fillRichTextEditor(page, "Question*", params.ratingQuestion.question);

  // Matrix Question
  await addElement(page, "Matrix");
  await fillRichTextEditor(page, "Question*", params.matrix.question);
  await fillMatrixLabels(page, "row", params.matrix.rows);
  await fillMatrixLabels(page, "column", params.matrix.columns);

  // CTA Question, with an external button
  await addElement(page, "Statement (Call to Action)");
  await fillRichTextEditor(page, "Question*", params.ctaQuestion.question);
  await page.locator("#buttonExternal").check();
  await page.getByRole("textbox", { name: "https://website.com" }).fill("https://example.com");
  await page.getByPlaceholder("Finish").fill(params.ctaQuestion.buttonLabel);

  // Date Question
  await addElement(page, "Date");
  await fillRichTextEditor(page, "Question*", params.date.question);
};
