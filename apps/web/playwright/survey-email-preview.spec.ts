import { expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { type Prisma } from "@formbricks/database/prisma";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import {
  EMBED_SURVEY_PREVIEW_CHOICE_IDS,
  EMBED_SURVEY_PREVIEW_HEADLINE,
  EMBED_SURVEY_PREVIEW_QUESTION_ID,
  createEmbedSurveyPreviewEmailSurvey,
} from "@/modules/email/fixtures/embed-survey-preview-email-fixture";
import { test } from "./lib/fixtures";

/**
 * Manual QA for changes touching the survey email preview:
 * 1. Check the React Email preview at http://localhost:3456/preview/survey/embed-survey-preview-email.
 * 2. Check the in-app summary email preview for the seeded kitchen sink survey.
 * 3. Send one preview email and compare it in new Outlook against the in-app preview.
 */

const createSurveySeed = async (
  workspaceId: string,
  userId: string,
  name: string,
  type: TSurveyElementTypeEnum = TSurveyElementTypeEnum.MultipleChoiceMulti
) => {
  const surveyFixture = createEmbedSurveyPreviewEmailSurvey(type);
  const blocks = surveyFixture.blocks as unknown as Prisma.InputJsonValue[];
  const endings = surveyFixture.endings as unknown as Prisma.InputJsonValue[];

  return prisma.survey.create({
    data: {
      workspaceId,
      createdBy: userId,
      name,
      status: "inProgress",
      type: "link",
      welcomeCard: surveyFixture.welcomeCard,
      blocks,
      endings,
      styling: surveyFixture.styling,
      surveyClosedMessage: surveyFixture.surveyClosedMessage,
      isBackButtonHidden: surveyFixture.isBackButtonHidden,
      isAutoProgressingEnabled: surveyFixture.isAutoProgressingEnabled,
      isCaptureIpEnabled: surveyFixture.isCaptureIpEnabled,
      isVerifyEmailEnabled: surveyFixture.isVerifyEmailEnabled,
    },
  });
};

test.describe("Survey Email Preview", () => {
  test("renders the real summary email preview with per-option links", async ({ page, users }) => {
    const timestamp = Date.now();
    const email = `survey-email-preview-${timestamp}@example.com`;
    const user = await users.create({
      email,
      name: `survey-email-preview-${timestamp}`,
      workspaceName: "Email Preview Workspace",
    });

    await user.login();
    await expect(page).toHaveURL(/\/workspaces\/[^/]+/);

    if (!user.workspaceId) {
      throw new Error("Workspace not seeded for test user");
    }
    const survey = await createSurveySeed(user.workspaceId, user.id, `Email Preview Survey ${timestamp}`);

    await page.goto(`/workspaces/${user.workspaceId}/surveys/${survey.id}/summary`);
    await page.getByRole("button", { name: "Distribute" }).click();
    await page.getByRole("button", { name: "Email embed" }).click();

    const previewShell = page.getByTestId("survey-email-preview-shell");
    const previewFrameElement = page.getByTestId("survey-email-preview-frame");
    const previewFrame = page.frameLocator('[data-testid="survey-email-preview-frame"]');

    await expect(previewShell).toBeVisible();
    await expect(previewFrameElement).toBeVisible();
    await expect(previewFrame.getByText(EMBED_SURVEY_PREVIEW_HEADLINE)).toBeVisible();
    await expect(previewFrame.getByText("Apples", { exact: true })).toBeVisible();
    await expect(previewFrame.getByText("Bananas", { exact: true })).toBeVisible();
    await expect(previewFrame.getByText("Pineapples", { exact: true })).toBeVisible();

    const firstChoiceLink = previewFrame.locator(
      `a[href*="skipPrefilled=true"][href*="${EMBED_SURVEY_PREVIEW_QUESTION_ID}=${encodeURIComponent(EMBED_SURVEY_PREVIEW_CHOICE_IDS.apples)}"]`
    );

    await expect(previewFrame.locator(`a[href*="${EMBED_SURVEY_PREVIEW_QUESTION_ID}="]`)).toHaveCount(3);
    await expect(firstChoiceLink).toHaveCount(1);
    await expect(firstChoiceLink).toContainText("Apples");
    await expect(firstChoiceLink).toHaveAttribute(
      "href",
      new RegExp(`${EMBED_SURVEY_PREVIEW_QUESTION_ID}=${EMBED_SURVEY_PREVIEW_CHOICE_IDS.apples}`)
    );
    await expect(firstChoiceLink).toHaveAttribute("href", /preview=true/);
    await expect(firstChoiceLink).toHaveAttribute("href", /skipPrefilled=true/);
    await expect(firstChoiceLink).toHaveAttribute("target", "_blank");

    const poweredByLink = previewFrame.getByRole("link", { name: "Powered by Formbricks" });
    await expect(poweredByLink).toHaveAttribute(
      "href",
      "https://formbricks.com?utm_source=formbricks-app&utm_medium=email&utm_campaign=powered_by_badge"
    );
  });
});
