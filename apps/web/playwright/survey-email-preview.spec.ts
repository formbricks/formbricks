import { type Page, expect } from "@playwright/test";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import {
  EMBED_SURVEY_PREVIEW_CHOICE_IDS,
  EMBED_SURVEY_PREVIEW_HEADLINE,
  EMBED_SURVEY_PREVIEW_QUESTION_ID,
  createEmbedSurveyPreviewEmailSurvey,
} from "@/modules/email/fixtures/embed-survey-preview-email-fixture";
import { test } from "./lib/fixtures";
import { seedPublishedSurvey } from "./utils/seed";

/**
 * Manual QA for changes touching the survey email preview:
 * 1. Check the React Email preview at http://localhost:3456/preview/survey/embed-survey-preview-email.
 * 2. Check the Email embed editor's preview for the seeded kitchen sink survey.
 * 3. Send one preview email and compare it in new Outlook against the in-app preview.
 */

const createSurveySeed = async (workspaceId: string, userId: string, name: string) => {
  const surveyFixture = createEmbedSurveyPreviewEmailSurvey(TSurveyElementTypeEnum.MultipleChoiceMulti);

  return seedPublishedSurvey({
    workspaceId,
    userId,
    name,
    elements: "none",
    data: {
      welcomeCard: surveyFixture.welcomeCard,
      blocks: surveyFixture.blocks,
      endings: surveyFixture.endings,
      // A nullable JSON column takes `undefined`, not `null`, for no styling; both leave the column empty.
      styling: surveyFixture.styling ?? undefined,
      surveyClosedMessage: surveyFixture.surveyClosedMessage,
      isBackButtonHidden: surveyFixture.isBackButtonHidden,
      isAutoProgressingEnabled: surveyFixture.isAutoProgressingEnabled,
      isCaptureIpEnabled: surveyFixture.isCaptureIpEnabled,
      isVerifyEmailEnabled: surveyFixture.isVerifyEmailEnabled,
    },
  });
};

const openNewEmailEmbed = async (page: Page, workspaceId: string, surveyId: string) => {
  await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/distributions`);
  await page.getByRole("button", { name: "New distribution" }).click();
  await page.getByRole("menuitem", { name: "Email embed" }).click();
  await expect(page).toHaveURL(/\/distributions\/[^/]+\/edit$/);
};

test.describe("Survey Email Preview", () => {
  test("the email embed preview shows the headline and one link per option", async ({ page, users }) => {
    const timestamp = Date.now();
    const email = `survey-email-preview-${timestamp}@example.com`;
    const user = await users.create({
      email,
      name: `survey-email-preview-${timestamp}`,
      workspaceName: "Email Preview Workspace",
    });

    await user.login();

    if (!user.workspaceId) {
      throw new Error("Workspace not seeded for test user");
    }
    const survey = await createSurveySeed(user.workspaceId, user.id, `Email Preview Survey ${timestamp}`);

    await openNewEmailEmbed(page, user.workspaceId, survey.id);

    // The editor shows the preview frame, with the headline and one link per option.
    await expect(page.getByTestId("email-preview-shell")).toBeVisible();
    const previewFrame = page.frameLocator('[data-testid="email-preview-frame"]');
    await expect(previewFrame.getByText(EMBED_SURVEY_PREVIEW_HEADLINE)).toBeVisible();
    const optionLinks = previewFrame.locator(`a[href*="${EMBED_SURVEY_PREVIEW_QUESTION_ID}="]`);
    await expect(optionLinks).toHaveCount(3);
    await expect(optionLinks).toContainText(["Apples", "Bananas", "Pineapples"]);
    // Each option's link prefills that option; the full href shape is pinned in
    // modules/email/embed-survey-preview-email.test.ts.
    await expect(optionLinks.first()).toHaveAttribute(
      "href",
      new RegExp(`${EMBED_SURVEY_PREVIEW_QUESTION_ID}=${EMBED_SURVEY_PREVIEW_CHOICE_IDS.apples}`)
    );
  });
});
