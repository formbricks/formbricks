import { type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { clickUntilVisible } from "./utils/click-until";
import { i18nValue } from "./utils/kitchen-sink";
import {
  type SdkHostPage,
  configuredAppUrl,
  serveSdkHostPage,
  showSurveyOnHostPage,
  trackAction,
} from "./utils/sdk-host-page";
import { OPEN_TEXT_PRESET_HEADLINE, type TLegacyQuestions, seedPublishedSurvey } from "./utils/seed";
import { openSeededSurveyInEditor } from "./utils/seeded-editor";

const CONTROL_HEADLINE = "How was the checkout?";

/** Makes the visitor's saved displays of a survey `days` older, as if they came back that much later. */
const ageDisplays = (page: Page, surveyId: string, days: number) =>
  page.evaluate(
    ({ surveyId, ms }) => {
      const saved = JSON.parse(localStorage.getItem("formbricks-js") ?? "{}") as {
        user?: { data?: { displays?: { surveyId: string; createdAt: string }[] } };
      };
      const displays = (saved.user?.data?.displays ?? []).filter((display) => display.surveyId === surveyId);
      for (const display of displays) {
        display.createdAt = new Date(new Date(display.createdAt).getTime() - ms).toISOString();
      }
      localStorage.setItem("formbricks-js", JSON.stringify(saved));
      return displays.length;
    },
    { surveyId, ms: days * 24 * 60 * 60 * 1000 }
  );

// ADR 0126. Only SDK Core follows the days: the old JS Core shows such a survey once.
test.describe("A survey shown at intervals until they respond (ENG-8621)", () => {
  let hostPage: SdkHostPage;
  let workspaceId = "";

  test.beforeAll(async () => {
    hostPage = await serveSdkHostPage({
      appUrl: configuredAppUrl(),
      getWorkspaceId: () => workspaceId,
      scriptPath: "/js/sdk/web.umd.cjs",
    });
  });

  test.afterAll(async () => {
    await hostPage.close();
  });

  test("shows again after the days set in the editor, and never after a response", async ({
    page,
    users,
  }) => {
    const user = await users.create({ skipSurveySeed: true });
    workspaceId = user.workspaceId ?? "";
    if (!workspaceId) throw new Error("users.create() did not return a workspaceId");

    const survey = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      type: "app",
      data: { displayOption: "displayMultiple" },
    });
    // Shows on every trigger, so seeing it proves the SDK had finished deciding about the other one.
    const control = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      type: "app",
      elements: [
        {
          id: "checkout",
          type: "openText",
          headline: i18nValue(CONTROL_HEADLINE),
          required: false,
          inputType: "text",
          charLimit: { enabled: false },
        },
      ] as unknown as TLegacyQuestions,
    });
    if (!survey.actionKey || !control.actionKey) throw new Error("A seeded survey has no action key");
    const { id: surveyId, actionKey } = survey;
    const controlKey = control.actionKey;

    await test.step("pick the option in the editor: it starts at 30 days and survives a reload", async () => {
      await user.login();
      const cardTrigger = page.locator("#recontactOptionsCardTrigger");
      const option = page.getByTestId("recontact-option-displayAtIntervals");
      const days = page.getByRole("spinbutton", { name: "Show again after" });
      const openCard = async () => {
        await openSeededSurveyInEditor(page, { workspaceId, surveyId });
        await page.getByRole("button", { name: "Settings", exact: true }).click();
        await clickUntilVisible(cardTrigger, option);
      };

      await openCard();
      await option.click();
      await expect(days).toHaveValue("30");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Changes saved.")).toBeVisible();

      await openCard();
      await expect(option.getByRole("radio")).toBeChecked();
      await expect(days).toHaveValue("30");
      expect(
        await prisma.survey.findUniqueOrThrow({
          where: { id: surveyId },
          select: { displayOption: true, displayIntervalDays: true },
        })
      ).toEqual({ displayOption: "displayOnce", displayIntervalDays: 30 });
    });

    const widget = page.locator("#formbricks-modal-container");
    const question = widget.getByText(OPEN_TEXT_PRESET_HEADLINE);
    const visit = () => showSurveyOnHostPage(page, hostPage.url, actionKey);
    const expectDisplays = (count: number) =>
      expect
        .poll(() => prisma.display.count({ where: { surveyId } }), {
          message: `the survey should have ${count.toString()} stored displays`,
          timeout: 15000,
        })
        .toBe(count);
    const expectHidden = async () => {
      await page.evaluate(trackAction, controlKey);
      await expect(widget.getByText(CONTROL_HEADLINE)).toBeVisible();
      await expect(question).toHaveCount(0);
    };

    await test.step("the visitor sees the survey", async () => {
      await visit();
      await expect(question).toBeVisible();
      await expectDisplays(1);
    });

    await test.step("they come back and don't see it", async () => {
      await visit();
      await expectHidden();
      await expectDisplays(1);
    });

    await test.step("31 days later they see it again, and respond", async () => {
      expect(await ageDisplays(page, surveyId, 31)).toBe(1);
      await visit();
      await expect(question).toBeVisible();
      await expectDisplays(2);
      await widget.getByRole("textbox").fill("Ship it");
      await widget.getByRole("button", { name: "Finish" }).click();
      await expect
        .poll(() => prisma.response.count({ where: { surveyId, finished: true } }), { timeout: 15000 })
        .toBe(1);
    });

    await test.step("after the response they never see it again, however much later", async () => {
      expect(await ageDisplays(page, surveyId, 400)).toBe(2);
      await visit();
      await expectHidden();
      await expectDisplays(2);
    });
  });
});
