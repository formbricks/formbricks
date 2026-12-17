import { type Page, expect } from "@playwright/test";
import { test } from "./lib/fixtures";
import { gotoSurveyList } from "./lib/utils";
import { activateSurvey, createSurveyFromScratch, pickCalendarDay } from "./utils/helper";

/** The toggle's switch, named by its label: the title followed by its description. */
const getDateToggleSwitch = (page: Page, toggleTitle: string) =>
  page.getByRole("switch", { name: new RegExp(`^${toggleTitle}`) });

/**
 * The date picker an enabled toggle reveals: the popover trigger inside the innermost element that holds
 * both the toggle's switch and a picker. Enabling a toggle can prefill a date, so the trigger is found by
 * its popover, not by its "Pick a date" placeholder.
 */
const getDatePickerTrigger = (page: Page, toggleTitle: string) => {
  const datePickerTriggers = page.getByRole("button").and(page.locator('[aria-haspopup="dialog"]'));
  return page
    .locator("div")
    .filter({ has: getDateToggleSwitch(page, toggleTitle) })
    .filter({ has: datePickerTriggers })
    .last()
    .getByRole("button")
    .and(page.locator('[aria-haspopup="dialog"]'));
};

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
  const datePickerTrigger = getDatePickerTrigger(page, toggleTitle);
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
