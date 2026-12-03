import { type Page, expect } from "@playwright/test";
import { test } from "./lib/fixtures";
import { gotoSurveyList } from "./lib/utils";
import { activateSurvey, createSurveyFromScratch, pickCalendarDay } from "./utils/helper";

// The switch is named by its title and description; the title leads.
const getDateToggleSwitch = (page: Page, toggleTitle: string) =>
  page.getByRole("switch", { name: new RegExp(`^${toggleTitle}`) });

const DATE_TRIGGER_NAME = /^(Pick a date|[A-Z][a-z]{2} \d{1,2}, \d{4})$/;

const ensureDateToggleEnabled = async (page: Page, toggleTitle: string) => {
  const toggleSwitch = getDateToggleSwitch(page, toggleTitle);

  if ((await toggleSwitch.getAttribute("aria-checked")) === "true") {
    return;
  }

  await toggleSwitch.click();
  await expect(toggleSwitch).toHaveAttribute("aria-checked", "true");
};

const openResponseOptions = async (page: Page) => {
  const publishOnDateLabel = page.getByText("Activate survey on date", { exact: true });

  if (await publishOnDateLabel.isVisible().catch(() => false)) {
    return;
  }

  await page.getByText("Response options", { exact: true }).click();
  await expect(publishOnDateLabel).toBeVisible();
};

const createMinimalSurvey = async (page: Page) => {
  await createSurveyFromScratch(page);
};

const pickDateForToggle = async (page: Page, toggleTitle: string, dayOffset: number) => {
  const targetDate = new Date();
  targetDate.setDate(targetDate.getDate() + dayOffset);
  await ensureDateToggleEnabled(page, toggleTitle);
  // Turning a toggle on may pre-fill its date, so the trigger is named either "Pick a date" or by the
  // date it shows. It is found in the innermost element holding both it and this toggle's switch.
  const datePickerTrigger = page
    .locator("div")
    .filter({ has: getDateToggleSwitch(page, toggleTitle) })
    .filter({ has: page.getByRole("button", { name: DATE_TRIGGER_NAME }) })
    .last()
    .getByRole("button", { name: DATE_TRIGGER_NAME });
  await expect(datePickerTrigger).toBeVisible();
  await datePickerTrigger.click();
  await pickCalendarDay(page, targetDate);

  return targetDate;
};

test.describe("Survey scheduling settings", () => {
  test.setTimeout(1000 * 60 * 3);

  test("schedules survey from draft and shows scheduled success toast", async ({ page, users }) => {
    const user = await users.create();
    await user.login();
    await gotoSurveyList(page, user.workspaceId);
    await createMinimalSurvey(page);

    await page
      .locator('nav[aria-label="Tabs"]')
      .getByRole("button", { name: "Settings", exact: true })
      .click();

    await openResponseOptions(page);
    await pickDateForToggle(page, "Activate survey on date", 2);
    await pickDateForToggle(page, "Close survey on date", 3);

    await activateSurvey(page, { via: "schedule" });
    await page.waitForURL(/\/workspaces\/[^/]+\/surveys\/[^/]+\/summary/);

    await expect(page.getByText("Survey scheduled successfully")).toBeVisible();
    await expect(page).toHaveURL(/\/workspaces\/[^/]+\/surveys\/[^/]+\/summary/);
  });
});
