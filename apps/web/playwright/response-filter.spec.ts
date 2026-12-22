import { createId } from "@paralleldrive/cuid2";
import { type Page, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { i18nValue } from "./utils/kitchen-sink";
import {
  SEEDED_ENDING_HEADLINE,
  type TLegacyQuestions,
  seedPublishedSurvey,
  seedResponse,
} from "./utils/seed";
import { addAdvancedRule, clearAllFilters, toggleQuickFilter } from "./utils/table-toolbar";

/**
 * **Filtering responses by a reserved field or a distribution, end to end (ENG-1848, ENG-8353).**
 *
 * The unit suites pin every layer on its own: enumeration and gating (getReservedFilterEntries),
 * the criteria mapping (getFormattedFilters), and the Prisma translation (buildWhereClause). This
 * walks the seam none of them reach — the real page: Advanced filter offers the catalog field, a rule
 * on it narrows the table through the real query, the no-value "is not set" operator inverts it, and
 * the filter follows the URL to Summary and into the filtered download (ENG-3536). The Distribution filter
 * gets one walk too: a Link's responses, and the Survey link's, which include those stored before
 * distributions with none named (where-clause unit tests pin the query).
 */

const QUESTION = "How did you hear about us?";
const CAMPAIGN_ANSWER = "From the newsletter";
const BARE_ANSWER = "Found it myself";

const seedSurvey = async (
  workspaceId: string,
  createdBy: string
): Promise<{ surveyId: string; questionId: string }> => {
  const questionId = createId();
  const questions = [
    {
      id: questionId,
      type: "openText",
      headline: i18nValue(QUESTION),
      required: true,
      inputType: "text",
      placeholder: i18nValue("Type your answer here..."),
      charLimit: { enabled: false },
    },
  ];

  const survey = await seedPublishedSurvey({
    workspaceId,
    userId: createdBy,
    name: "Response filter survey",
    elements: questions as unknown as TLegacyQuestions,
    data: { welcomeCard: { enabled: false, timeToFinish: false, showResponseCount: false } },
  });

  return { surveyId: survey.id, questionId };
};

const submitAnswer = async (page: Page, answer: string): Promise<void> => {
  await expect(page.getByText(QUESTION)).toBeVisible();
  await page.getByPlaceholder("Type your answer here...").fill(answer);
  await page.getByRole("button", { name: "Finish" }).click();
  await expect(page.getByText(SEEDED_ENDING_HEADLINE)).toBeVisible({ timeout: 60000 });
};

test.describe("Response filtering @slow", () => {
  test("filters the table by UTM Source, including the no-value Is-set family", async ({
    page,
    users,
  }, testInfo) => {
    const owner = await users.create({ skipSurveySeed: true });
    if (!owner.workspaceId) throw new Error("users.create() did not return a workspaceId");
    const { surveyId } = await seedSurvey(owner.workspaceId, owner.id);

    await page.goto(`/s/${surveyId}?utm_source=newsletter`);
    await submitAnswer(page, CAMPAIGN_ANSWER);
    await page.evaluate(() => window.localStorage.clear());
    await page.goto(`/s/${surveyId}`);
    await submitAnswer(page, BARE_ANSWER);
    await expect
      .poll(async () => prisma.response.count({ where: { surveyId } }), {
        timeout: 20000,
        message: "Both submitted responses should be stored",
      })
      .toBe(2);

    await owner.login();
    await page.goto(`/workspaces/${owner.workspaceId}/surveys/${surveyId}/responses`);
    // The table renders an answer in more than one span, so assert via first()/count.
    await expect(page.getByText(CAMPAIGN_ANSWER).first()).toBeVisible({ timeout: 60000 });
    await expect(page.getByText(BARE_ANSWER).first()).toBeVisible();

    await test.step("UTM Source is newsletter → only the campaign response remains", async () => {
      await addAdvancedRule(page, { property: "UTM source", operator: "is", value: "newsletter" });

      // Positive first: once the expected row has re-rendered, the absence check is meaningful
      // (an empty still-loading table would satisfy toHaveCount(0) immediately).
      await expect(page.getByText(CAMPAIGN_ANSWER).first()).toBeVisible();
      await expect(page.getByText(BARE_ANSWER)).toHaveCount(0);
      await expect(page.getByTestId("table-match-count")).toHaveText("1 result");
    });

    await test.step("UTM Source is not set → only the bare response remains", async () => {
      await clearAllFilters(page);
      await addAdvancedRule(page, { property: "UTM source", operator: "is not set" });

      await expect(page.getByText(BARE_ANSWER).first()).toBeVisible();
      await expect(page.getByText(CAMPAIGN_ANSWER)).toHaveCount(0);
    });

    await test.step("the filter follows to Summary and into the filtered download", async () => {
      await page.getByRole("link", { name: "Summary" }).click();
      await expect(page).toHaveURL(/\/summary\?filter%5Bmeta\.utmSource%5D%5BisNotSet%5D=true/);
      await expect(page.getByTestId("table-match-count")).toHaveText("1 result");

      await page.getByTestId("fb__custom-filter-export").click();
      const downloadPromise = page.waitForEvent("download");
      await page.getByTestId("export-submit").click();
      const download = await downloadPromise;
      const csvPath = testInfo.outputPath(download.suggestedFilename());
      await download.saveAs(csvPath);
      const csv = await readFile(csvPath, "utf8");
      expect(csv).toContain(BARE_ANSWER);
      expect(csv).not.toContain(CAMPAIGN_ANSWER);
    });
  });

  test("filters the table by distribution; a response that names none is the Survey link's", async ({
    page,
    users,
  }) => {
    const owner = await users.create({ skipSurveySeed: true });
    if (!owner.workspaceId) throw new Error("users.create() did not return a workspaceId");
    const { surveyId, questionId } = await seedSurvey(owner.workspaceId, owner.id);
    const newsletter = await prisma.distribution.create({
      data: { name: "Newsletter", type: "link", status: "active", surveyId, workspaceId: owner.workspaceId },
      select: { id: true },
    });
    await seedResponse({
      surveyId,
      data: { [questionId]: CAMPAIGN_ANSWER },
      extra: { distributionId: newsletter.id },
    });
    // Stored before distributions: it names none.
    await seedResponse({ surveyId, data: { [questionId]: BARE_ANSWER } });

    await owner.login();
    await page.goto(`/workspaces/${owner.workspaceId}/surveys/${surveyId}/responses`);
    await expect(page.getByText(CAMPAIGN_ANSWER).first()).toBeVisible({ timeout: 60000 });
    await expect(page.getByText(BARE_ANSWER).first()).toBeVisible();

    await test.step("Newsletter → only the response made through it", async () => {
      await toggleQuickFilter(page, "Distribution", "Newsletter");
      await expect(page.getByText(CAMPAIGN_ANSWER).first()).toBeVisible();
      await expect(page.getByText(BARE_ANSWER)).toHaveCount(0);
      await expect(page.getByTestId("table-match-count")).toHaveText("1 result");
    });

    await test.step("Survey link → the response that names no distribution", async () => {
      await clearAllFilters(page);
      await toggleQuickFilter(page, "Distribution", "Survey link");
      await expect(page.getByText(BARE_ANSWER).first()).toBeVisible();
      await expect(page.getByText(CAMPAIGN_ANSWER)).toHaveCount(0);
      await expect(page.getByTestId("table-match-count")).toHaveText("1 result");
    });
  });
});
