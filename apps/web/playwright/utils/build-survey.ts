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

export const createSurvey = async (page: Page, params: CreateSurveyParams) => {
  await createSurveyFromScratch(page);

  // Welcome Card
  await expect(page.locator("#welcome-toggle")).toBeVisible();
  await page.getByText("Welcome Card").click();
  await page.locator("#welcome-toggle").check();

  // Use the helper function for rich text editors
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

  // Multi Select Question
  await addElement(page, "Multi-Select", { exact: true });
  await fillRichTextEditor(page, "Question*", params.multiSelectQuestion.question);
  await addDescription(page, { exact: true });
  await fillRichTextEditor(page, "Description", params.multiSelectQuestion.description);
  await fillChoiceOptions(page, params.multiSelectQuestion.options);

  // Rating Question
  await addElement(page, "Rating");
  await fillRichTextEditor(page, "Question*", params.ratingQuestion.question);
  await addDescription(page, { exact: true });
  await fillRichTextEditor(page, "Description", params.ratingQuestion.description);
  await page.getByPlaceholder("Not good").fill(params.ratingQuestion.lowLabel);
  await page.getByPlaceholder("Very satisfied").fill(params.ratingQuestion.highLabel);

  // NPS Question
  await addElement(page, "Net Promoter Score (NPS)");
  await fillRichTextEditor(page, "Question*", params.npsQuestion.question);
  await page.getByLabel("Lower label").fill(params.npsQuestion.lowLabel);
  await page.getByLabel("Upper label").fill(params.npsQuestion.highLabel);

  // CTA Question
  await addElement(page, "Statement (Call to Action)");
  await fillRichTextEditor(page, "Question*", params.ctaQuestion.question);

  // Enable external button and fill URL
  await page.locator("#buttonExternal").check();
  await page.getByRole("textbox", { name: "https://website.com" }).fill("https://example.com");
  await page.getByPlaceholder("Finish").fill(params.ctaQuestion.buttonLabel);

  // Consent Question
  await addElement(page, "Consent");
  await fillRichTextEditor(page, "Question*", params.consentQuestion.question);
  await page.getByPlaceholder("I agree to the terms and").fill(params.consentQuestion.checkboxLabel);

  // Picture Select Question
  await addElement(page, "Picture Selection");
  await fillRichTextEditor(page, "Question*", params.pictureSelectQuestion.question);
  await addDescription(page);
  await fillRichTextEditor(page, "Description", params.pictureSelectQuestion.description);

  await uploadImageChoicesForPictureSelection(page);
  await page.getByRole("button", { name: "Image alt text, choice 1", exact: true }).click();
  const altTextDialog = page.getByRole("dialog", { name: "Add alt text" });
  await altTextDialog
    .getByLabel("Image alt text, choice 1", { exact: true })
    .fill(params.pictureSelectQuestion.firstChoiceAltText);
  await altTextDialog.getByRole("button", { name: "Done" }).click();
  await expect(altTextDialog).toBeHidden();

  // File Upload Question
  await addElement(page, "File Upload");
  await fillRichTextEditor(page, "Question*", params.fileUploadQuestion.question);

  // Matrix Upload Question
  await addElement(page, "Matrix");
  await fillRichTextEditor(page, "Question*", params.matrix.question);
  await addDescription(page, { exact: true });
  await fillRichTextEditor(page, "Description", params.matrix.description);
  await fillMatrixLabels(page, "row", params.matrix.rows);
  await fillMatrixLabels(page, "column", params.matrix.columns);

  // Fill Address Question
  await addElement(page, "Address");
  await fillRichTextEditor(page, "Question*", params.address.question);
  await page.getByRole("row", { name: "Address Line 2" }).getByRole("switch").nth(1).click();
  await page.getByRole("row", { name: "City" }).getByRole("cell").nth(2).click();
  await page.getByRole("row", { name: "State" }).getByRole("switch").nth(1).click();
  await page.getByRole("row", { name: "Zip" }).getByRole("cell").nth(2).click();
  await page.getByRole("row", { name: "Country" }).getByRole("switch").nth(1).click();

  // Fill Contact Info Question
  await addElement(page, "Contact Info");
  await fillRichTextEditor(page, "Question*", params.contactInfo.question);
  await page.getByRole("row", { name: "Last Name" }).getByRole("switch").nth(1).click();
  await page.getByRole("row", { name: "Email" }).getByRole("switch").nth(1).click();
  await page.getByRole("row", { name: "Phone" }).getByRole("switch").nth(1).click();
  await page.getByRole("row", { name: "Company" }).getByRole("switch").nth(1).click();

  // Fill Ranking question, with an "Other" option respondents can rank and describe
  await addElement(page, "Ranking");
  await fillRichTextEditor(page, "Question*", params.ranking.question);
  await fillChoiceOptions(page, params.ranking.choices);
  await page.getByRole("button", { name: "Add “Other”" }).click();
};
