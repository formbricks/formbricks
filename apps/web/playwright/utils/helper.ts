import { expect, test } from "@playwright/test";
import { Locator, Page } from "playwright";
import { clickUntilVisible } from "@/playwright/utils/click-until";

// The helpers are grouped by what they drive in the files below; this module re-exports them so specs
// and fixtures keep one import path.
export { createSurveyWithLogic } from "@/playwright/utils/build-survey-with-logic";
export { createSurvey } from "@/playwright/utils/build-survey";
export {
  addEmbeddedField,
  editEmbeddedField,
  editorPanel,
  embeddedDataCardTrigger,
  embeddedFieldRow,
  openEmbeddedDataCard,
} from "@/playwright/utils/embedded-fields";
export {
  PLAYWRIGHT_PICTURE_SELECTION_FILES,
  mockStorageUploads,
  uploadFileForFileUploadQuestion,
  uploadImageChoicesForPictureSelection,
  waitForPendingFileUploads,
} from "@/playwright/utils/file-uploads";
export {
  createSurveyFromScratch,
  useSelectedTemplate,
  waitForSurveyCreateResponse,
  waitForSurveyEditor,
} from "@/playwright/utils/survey-creation";
export {
  addElement,
  ensureChoiceCount,
  ensureMatrixLabelCount,
  fillChoiceOptions,
  fillMatrixLabels,
  fillModalRichTranslation,
  fillModalTranslation,
  fillRichTextEditor,
} from "@/playwright/utils/survey-editor";
export { addFlowRule, pickCalendarDay, setExpressionMode } from "@/playwright/utils/survey-logic-editor";
export { EDITOR_ERRORS_BADGE_NAME, activateSurvey, publishSurvey } from "@/playwright/utils/survey-publish";

/** Signs in through the login form, the way a person does. */
export const login = async (page: Page, email: string, password: string): Promise<void> => {
  await page.goto("/auth/login");

  // Retried: a click that lands before the page hydrates is dropped and the form stays closed.
  await clickUntilVisible(
    page.getByRole("button", { name: "Log in with email" }),
    page.getByPlaceholder("work@email.com")
  );

  await page.getByPlaceholder("work@email.com").fill(email);

  await expect(page.getByPlaceholder("*******")).toBeVisible();

  await page.getByPlaceholder("*******").click();
  await page.getByPlaceholder("*******").fill(password);
  await page.getByRole("button", { name: "Log in with email" }).click();
};

/**
 * Waits until the page shows a licence-gated feature or the sign that it is unavailable, and stops the
 * test on that sign: a skip on a local machine whose licence may lack the feature, a failure in CI, whose
 * Enterprise licence must include it — a silent skip there would turn a broken gate into a green run.
 * A Hidden page answers "Page not found"; an Upsell shows the "Formbricks Pro" label. `upgradePrompt` is
 * the page's own sign when it is neither.
 */
export const requireLicensedFeature = async (
  page: Page,
  feature: Locator,
  name: string,
  upgradePrompt: Locator = page
    .getByRole("heading", { name: "Page not found" })
    .or(page.getByText("Formbricks Pro", { exact: true }))
): Promise<void> => {
  await expect(feature.or(upgradePrompt).first()).toBeVisible();
  if (!(await upgradePrompt.isVisible())) return;

  const message = `The instance's licence does not include ${name}: the page shows an upgrade prompt.`;
  if (process.env.CI) throw new Error(`${message} CI's Enterprise licence must include it.`);
  test.skip(true, message);
};
