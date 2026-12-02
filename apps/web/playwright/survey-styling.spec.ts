import { type Page, expect } from "@playwright/test";
import { test } from "./lib/fixtures";
import { gotoSurveyList } from "./lib/utils";
import { clickUntilExpanded } from "./utils/click-until";
import { createSurveyFromScratch, publishSurvey } from "./utils/helper";

test.describe("Survey Styling", async () => {
  // Shared Helpers
  // Opens a styling section by its expanded state (clicked until it says it is open, see `clickUntil`).
  const openAccordion = (page: Page, name: string) =>
    clickUntilExpanded(
      page.locator("[aria-expanded]").filter({ hasText: name }).locator("visible=true").last()
    );

  const setColor = async (page: Page, label: string, hex: string) => {
    const labelEl = page.locator("label").filter({ hasText: label }).locator("visible=true").last();
    const container = labelEl.locator("..");
    await container.getByRole("textbox").fill(hex.replace("#", ""));
    await container.getByRole("textbox").blur();
  };

  const setDimension = async (page: Page, label: string, value: string) => {
    const labelEl = page.locator("label").filter({ hasText: label }).locator("visible=true").last();
    const container = labelEl.locator("..");
    // Try finding number input, fallback to simple fill if it's text
    const input = container.locator('input[type="number"], input[type="text"]').first();
    await input.fill(value);
    await input.blur();
  };

  // How each styling field maps to the preview's CSS variables is unit-tested in
  // packages/surveys/src/lib/styles.test.ts, and what Suggest colors derives in
  // apps/web/lib/styling/constants.test.ts. This proves the page saves the theme it shows.
  test("Workspace styling is saved and kept after a reload", async ({ page, users }) => {
    const user = await users.create();
    await user.login();
    await page.goto(`/workspaces/${user.workspaceId}/settings/workspace/look`);
    // The live preview loads its survey bundle after the page; on the first page of a fresh session that
    // can take longer than an assertion's default 5s, so wait for it to mount before reading it.
    await expect(page.locator("#fbjs").first()).toBeAttached({ timeout: 30_000 });

    const openHeadlineSettings = async () => {
      await openAccordion(page, "Survey styling");
      await openAccordion(page, "Headlines & Descriptions");
    };
    const fieldContainer = (label: string) =>
      page.locator("label").filter({ hasText: label }).locator("visible=true").last().locator("..");

    const openDarkCardStyling = async () => {
      await page.locator('label[for="styling-appearance-dark"]').click();
      await expect(page.locator("#fbjs").first()).toHaveAttribute("data-appearance", "dark");
      await openAccordion(page, "Card styling");
    };

    // One light field and one Dark-tab override, so both palettes make the save-and-reload round trip.
    await openHeadlineSettings();
    await setColor(page, "Headline Color", "aa0000");
    await openDarkCardStyling();
    await setColor(page, "Card background color", "1b1530");

    await page.getByRole("button", { name: "Save", exact: true }).first().click();
    await expect(page.getByText("Styling updated successfully")).toBeVisible();

    await page.reload();
    await openHeadlineSettings();
    await expect(fieldContainer("Headline Color").getByRole("textbox")).toHaveValue("aa0000");
    await openDarkCardStyling();
    await expect(fieldContainer("Card background color").getByRole("textbox")).toHaveValue("1b1530");
  });

  test("Survey Specific Styling (Survey Editor Override)", async ({ page, users }) => {
    const user = await users.create();
    await user.login();
    await gotoSurveyList(page, user.workspaceId);

    await createSurveyFromScratch(page);

    // Ensure Welcome Card is active so we can see it
    await page.locator("p", { hasText: "Welcome card" }).first().click({ force: true });

    // Check toggle state for Welcome Card, once the opened card has rendered it
    const welcomeToggle = page.locator("#welcome-toggle");
    await expect(welcomeToggle).toBeVisible();
    if ((await welcomeToggle.getAttribute("data-state")) === "unchecked") {
      await welcomeToggle.click();
    }

    // Set Headline Text so we can verify it
    // The selector needs to be robust.
    // We try looking for the input labeled "Note" or aria-labelledby="headline"
    const headlineInput = page.locator('[aria-labelledby="headline"]').first();
    await expect(headlineInput).toBeVisible();
    await headlineInput.fill("My Custom Headline");
    await headlineInput.blur(); // Trigger save
    await expect(headlineInput).toHaveText("My Custom Headline");

    // Navigate to Styling tab
    await page.getByRole("button", { name: "Styling" }).click();

    // Toggle "Use custom styling for this survey" (Survey override)
    const addCustomStyles = page
      .locator("label")
      .filter({ hasText: /custom styling|custom styles/i })
      .first();
    const toggleInput = page.locator(`button#${await addCustomStyles.getAttribute("for")}`);
    // If we can't find by ID, try clicking the label or simple check
    if (!(await toggleInput.isChecked())) {
      await addCustomStyles.click();
    }

    // Apply Overrides
    await openAccordion(page, "Survey styling");
    await openAccordion(page, "Headlines & Descriptions");

    // Override Headline Color (Blue)
    await setColor(page, "Headline Color", "0000ff");
    await setDimension(page, "Headline Font Size", "30");

    // Click Restart to be sure we are on welcome card
    await page.getByRole("button", { name: "Restart" }).click();

    // Check Preview Computed Styles. The preview re-renders after the override; the assertions retry until it has.
    const headlinePreview = page.locator("#fbjs .label-headline").first();
    await expect(headlinePreview).toBeVisible();
    await expect(headlinePreview).toHaveText("My Custom Headline");

    // Verify color override applied (computed style)
    await expect(headlinePreview).toHaveCSS("color", "rgb(0, 0, 255)"); // Blue

    // The editor's headline size reaches the welcome card headline too (ENG-3554 headline fix).
    await expect(headlinePreview).toHaveCSS("font-size", "30px");
    const editorCss = await page.evaluate(
      () => document.getElementById("formbricks__css__custom")?.innerHTML
    );
    expect(editorCss).toContain("--fb-element-headline-font-size: 30px");
  });

  // ENG-3553. A synthetic CMS-style stylesheet (M2.11): its `@import` is removed (processor unit tests
  // cover the removal and its warning) without blocking the rest, the supported `data-fb-part` hooks
  // style the preview and the published survey, and survey CSS wins over workspace CSS. Self-hosted in
  // E2E, so there is no plan gate.
  test("Custom CSS: workspace and survey CSS reach the link survey", async ({ page, users }) => {
    const user = await users.create();
    await user.login();
    const { workspaceId } = user;

    const workspaceCss = [
      '@import url("https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap");',
      ":root { --acme-ink: #10283a; --acme-brand: #1f5f8b; }",
      '[data-fb-part="headline"] { color: var(--acme-ink); font-weight: 600; }',
      '[data-fb-part="button-primary"] { background: var(--acme-brand); border-radius: 999px; }',
    ].join("\n");
    const surveyCss = '[data-fb-part="button-primary"] { background-color: rgb(200, 30, 60); }';
    const ink = "rgb(16, 40, 58)";
    const surveyButton = "rgb(200, 30, 60)";

    await test.step("Workspace CSS styles the preview despite the removed @import", async () => {
      await page.goto(`/workspaces/${workspaceId}/settings/workspace/look`);
      await page.getByRole("button", { name: /^Custom CSS/ }).click();
      await page.getByLabel("Base CSS", { exact: true }).fill(workspaceCss);

      // The preview renders only CSS the server validated, so this also waits for validation.
      await expect(page.locator('#fbjs [data-fb-part="headline"]').first()).toHaveCSS("color", ink);
    });

    await test.step("The page's one Save stores the workspace CSS with the theme", async () => {
      await page
        .locator("form")
        .filter({ has: page.getByRole("button", { name: /^Custom CSS/ }) })
        .getByRole("button", { name: "Save", exact: true })
        .click();
      // The removed @import is counted in the page's one confirmation.
      await expect(page.getByText("Styling saved. 1 CSS rule was removed.")).toBeVisible();

      await page.reload();
      await page.getByRole("button", { name: /^Custom CSS/ }).click();
      await expect(page.getByLabel("Base CSS", { exact: true })).toHaveValue(workspaceCss);
    });

    let surveyId = "";
    await test.step("The survey inherits workspace CSS and adds its own", async () => {
      await page.goto(`/workspaces/${workspaceId}/surveys`);
      surveyId = await createSurveyFromScratch(page);
      await page.getByRole("button", { name: "Styling" }).click();
      // Survey CSS follows the survey's other style overrides (ENG-3723).
      const addCustomStyles = page.getByRole("switch", { name: "Use custom styling for this survey" });
      await addCustomStyles.click();
      await page.getByRole("button", { name: /^Custom CSS/ }).click();
      await page.getByLabel("Survey base CSS", { exact: true }).fill(surveyCss);

      const preview = page.locator("#fbjs");
      const previewButton = preview.locator('[data-fb-part="button-primary"]').first();
      await expect(previewButton).toHaveCSS("background-color", surveyButton);
      await expect(preview.locator('[data-fb-part="headline"]').first()).toHaveCSS("color", ink);

      // Off, the survey's CSS stops applying while the workspace CSS stays; on again, it is back.
      await addCustomStyles.click();
      await expect(previewButton).not.toHaveCSS("background-color", surveyButton);
      await expect(preview.locator('[data-fb-part="headline"]').first()).toHaveCSS("color", ink);
      await addCustomStyles.click();
      await expect(previewButton).toHaveCSS("background-color", surveyButton);
    });

    await test.step("Respondents get both, with the survey CSS winning", async () => {
      await publishSurvey(page);
      await page.goto(`/s/${surveyId}`);

      await expect(page.locator('[data-fb-part="headline"]').first()).toHaveCSS("color", ink);
      await expect(page.locator('[data-fb-part="button-primary"]').first()).toHaveCSS(
        "background-color",
        surveyButton
      );
    });
  });
});
