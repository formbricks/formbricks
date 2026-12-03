import { type Page, expect } from "@playwright/test";
import { test } from "./lib/fixtures";
import { activateSurvey, createSurveyFromScratch, createXMTemplateSurvey } from "./utils/helper";

// The first survey lands on its summary page live: the summary opens the "survey is active" dialog
// with the link respondents use.
const expectLiveSurveySummary = async (page: Page) => {
  await expect(page).toHaveURL(/\/workspaces\/[^/]+\/surveys\/([^/]+)\/summary(\?.*)?$/);
  const surveyId = /\/surveys\/([^/]+)\/summary/.exec(page.url())?.[1] ?? "";
  const dialog = page.getByRole("dialog").filter({ hasText: "Your survey is active." });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Survey URL" })).toHaveValue(
    new RegExp(`/s/${surveyId}$`)
  );
};

test.describe("Onboarding Flow Test", async () => {
  test("start from scratch", async ({ page, users }) => {
    const user = await users.create({ skipSurveySeed: true });
    await user.login({ openApp: true });

    await page.waitForURL(/\/organizations\/[^/]+\/workspaces\/new\/survey/);
    await createSurveyFromScratch(page, { mode: "cx" });
    await activateSurvey(page, { via: "saveAndClose" });

    await expectLiveSurveySummary(page);
  });

  test("use template", async ({ page, users }) => {
    const user = await users.create({ skipSurveySeed: true });
    await user.login({ openApp: true });

    await page.waitForURL(/\/organizations\/[^/]+\/workspaces\/new\/survey/);
    await page.getByRole("button", { name: "Use a template" }).click();

    await page.waitForURL(/\/organizations\/[^/]+\/workspaces\/new\/templates/);
    await createXMTemplateSurvey(page, "NPS Net Promoter Score");
    await activateSurvey(page, { via: "saveAndClose" });

    await expectLiveSurveySummary(page);
  });
});
