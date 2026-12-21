import { type Page, expect } from "@playwright/test";
import { parse } from "csv-parse/sync";
import { readFile } from "node:fs/promises";
import { prisma } from "@formbricks/database";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import {
  EMBED_SURVEY_PREVIEW_CHOICE_IDS,
  EMBED_SURVEY_PREVIEW_HEADLINE,
  EMBED_SURVEY_PREVIEW_QUESTION_ID,
  createEmbedSurveyPreviewEmailSurvey,
} from "@/modules/email/fixtures/embed-survey-preview-email-fixture";
import { test } from "./lib/fixtures";
import { requireLicensedFeature } from "./utils/helper";
import {
  answer,
  answerBox,
  expectEndingCard,
  pollStoredResponse,
  seedOpenTextSurvey,
} from "./utils/link-survey";
import {
  OPEN_TEXT_PRESET_HEADLINE,
  SEEDED_ENDING_HEADLINE,
  emailSegmentFilters,
  seedPublishedSurvey,
} from "./utils/seed";

/**
 * Manual QA for changes touching the survey email preview:
 * 1. Check the React Email preview at http://localhost:3456/preview/survey/embed-survey-preview-email.
 * 2. Check the in-app summary email preview for the seeded kitchen sink survey.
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

const openDistributionDialog = async (page: Page, workspaceId: string, surveyId: string) => {
  // A link survey's Distribute button opens its Distributions tab; `?share=true` still opens the dialog
  // until ENG-8354 removes it.
  await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/summary?share=true`);
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Distribute" }).click();
  return dialog;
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

    const dialog = await openDistributionDialog(page, user.workspaceId, survey.id);
    await dialog.getByRole("button", { name: "Email embed" }).click();

    // The modal opens with the preview frame, which shows the headline and one link per option.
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

test("distributes a survey by anonymous link, website embed and personal link", async ({
  page,
  users,
  browser,
  baseURL,
}) => {
  const { user, workspaceId, surveyId, question } = await seedOpenTextSurvey(
    users,
    OPEN_TEXT_PRESET_HEADLINE
  );
  const { contactDirectoryId: directoryId } = await prisma.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
    select: { contactDirectoryId: true },
  });
  if (!directoryId) throw new Error("Missing contact directory");
  const email = "recipient@example.com";
  const [contact, segment] = await Promise.all([
    prisma.contact.create({
      data: {
        workspaceId,
        directoryId,
        attributes: {
          create: {
            value: email,
            attributeKey: { connect: { directoryId_key: { directoryId, key: "email" } } },
          },
        },
      },
      select: { id: true },
    }),
    prisma.segment.create({
      data: {
        workspaceId,
        directoryId,
        title: "Recipients",
        isPrivate: false,
        filters: emailSegmentFilters(email),
      },
      select: { title: true },
    }),
  ]);

  await user.login();
  const dialog = await openDistributionDialog(page, workspaceId, surveyId);
  const surveyUrl = new URL(`/s/${surveyId}`, baseURL).href;
  const respondent = await browser.newPage();
  try {
    await test.step("the anonymous link opens the published question", async () => {
      await dialog.getByRole("button", { name: "Anonymous links" }).click();
      const link = dialog.getByRole("textbox", { name: "Survey URL" });
      await expect(link).toHaveValue(surveyUrl);
      await respondent.goto(await link.inputValue());
      await expect(answerBox(respondent, question)).toBeVisible();
    });
    await test.step("the website snippet embeds this survey", async () => {
      await dialog.getByRole("button", { name: "Website embed" }).click();
      await expect(dialog.locator("code")).toContainText(`src="${surveyUrl}"`);
    });
    await test.step("the downloaded personal link attributes the answer to its recipient", async () => {
      const personal = dialog.getByRole("button", { name: "Personal links" });
      await personal.click();
      const recipients = dialog.getByRole("combobox");
      await requireLicensedFeature(
        page,
        recipients,
        "Contacts",
        dialog.getByText("Generate personal links for a segment and link each response to its contact.")
      );
      await recipients.click();
      await page.getByRole("option", { name: segment.title }).click();
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        dialog.getByRole("button", { name: "Generate & download links" }).click(),
      ]);
      const csv = await readFile(await download.path(), "utf8");
      const rows = parse(csv, { columns: true }) as { Email: string; "Personal Link": string }[];
      expect(rows).toMatchObject([{ Email: email, "Personal Link": expect.any(String) }]);
      const link = rows[0]["Personal Link"];
      expect(new URL(link).pathname).toMatch(/^\/c\//);
      await respondent.goto(link);
      const feedback = "More translations";
      await answer(respondent, question, feedback);
      await expectEndingCard(respondent, SEEDED_ENDING_HEADLINE);
      await pollStoredResponse(
        surveyId,
        (response) => response,
        "The personal link identifies the recipient"
      ).toMatchObject({ contactId: contact.id, finished: true, data: { [question.id]: feedback } });
    });
  } finally {
    await respondent.close();
  }
});
