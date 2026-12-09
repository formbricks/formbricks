import { type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { gotoSurveyList } from "./lib/utils";
import { clickUntil, clickUntilExpanded, clickUntilURL, clickUntilVisible } from "./utils/click-until";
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

  // Organization settings › Brand kits, then the editor of the kit its link names (ENG-7662): the
  // full-page editor that replaced the Appearance page's theme and CSS editors. A kit opens once SpiceDB
  // holds it (ADR-0068), and a seeded one waits for the outbox worker, so the visit is retried until the
  // editor shows.
  const openBrandKitEditor = async (page: Page, organizationId: string, linkName: RegExp | string) => {
    await expect(async () => {
      await page.goto(`/organizations/${organizationId}/settings/brand-kits`);
      await clickUntilURL(
        page.getByRole("link", { name: linkName, exact: typeof linkName === "string" }).first(),
        new RegExp(`/organizations/${organizationId}/brand-kits/[^/]+$`)
      );
      await expect(page.getByRole("textbox", { name: "Brand kit name" })).toBeVisible({ timeout: 10_000 });
    }).toPass({ timeout: 60_000 });
  };

  // One of the kit editor's folding Style panels (Card, Custom CSS…), by the start of its toggle's name:
  // a folded panel's name also carries its summary.
  const openStylePanel = (page: Page, title: string) =>
    clickUntilExpanded(page.getByRole("button", { name: new RegExp(`^${title}`) }).first());

  const saveBrandKit = (page: Page) => page.getByRole("button", { name: "Save", exact: true }).click();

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
  // apps/web/lib/styling/constants.test.ts. This proves the brand kit editor saves the look it shows.
  test("Brand kit styling is saved and kept after a reload", async ({ page, users }) => {
    const user = await users.create();
    await user.login();

    // A new workspace starts with its own kit, the only one in the organization.
    await openBrandKitEditor(page, user.organizationId, /^Edit /);

    // Colors and text starts open; its Headlines & Descriptions section does not.
    const openHeadlineSettings = () => openAccordion(page, "Headlines & Descriptions");
    const fieldContainer = (label: string) =>
      page.locator("label").filter({ hasText: label }).locator("visible=true").last().locator("..");

    const openDarkCardStyling = async () => {
      await page.locator('label[for="styling-appearance-dark"]').click();
      await expect(page.locator("#fbjs").first()).toHaveAttribute("data-appearance", "dark");
      await openStylePanel(page, "Card");
    };

    // One light field and one Dark-tab override, so both palettes make the save-and-reload round trip.
    await openHeadlineSettings();
    await setColor(page, "Headline Color", "aa0000");
    await openDarkCardStyling();
    await setColor(page, "Card background color", "1b1530");

    await saveBrandKit(page);
    await expect(page.getByText(/^Brand kit saved/)).toBeVisible();

    await page.reload();
    await openHeadlineSettings();
    await expect(fieldContainer("Headline Color").getByRole("textbox")).toHaveValue("aa0000");
    await openDarkCardStyling();
    await expect(fieldContainer("Card background color").getByRole("textbox")).toHaveValue("1b1530");

    // The email style (ENG-7914): the Email tab's preview is rendered on the server from the unsaved
    // draft, and the kit's one Save stores it with the rest. Which colors an unset field follows is
    // unit-tested in resolve-email-style.test.ts.
    await test.step("The Email tab's Brand reaches the sample email and is kept after a reload", async () => {
      const emailTab = page
        .getByRole("navigation", { name: "Brand kit sections" })
        .getByRole("button", { name: "Email" });
      // The email's "Brand" (not "Brand text", the Survey tab's "Brand color" or "Brand kit name"); while it
      // follows the survey style, its hint is part of its name.
      const brandField = page.getByRole("textbox", { name: /^Brand(\s+From survey style)?$/ });
      const openEmailTab = () => clickUntilVisible(emailTab, brandField);

      await openEmailTab();
      await brandField.fill("7c3aed");
      await brandField.blur();
      // The sample email's button sits on a cell in Brand.
      const sampleEmail = page.frameLocator('[data-testid="email-preview-frame"]');
      await expect(sampleEmail.locator('[bgcolor="#7c3aed"]').first()).toBeAttached();

      await saveBrandKit(page);
      await expect(page.getByText(/^Brand kit saved/)).toBeVisible();

      await page.reload();
      await openEmailTab();
      await expect(brandField).toHaveValue("7c3aed");
    });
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

    // Apply Overrides. Custom styling shows the kit editor's panels, Colors and text open.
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
  // style the preview and the published survey, and survey CSS wins over the brand kit's CSS. The kit
  // reaches the survey through the Appearance page's kit picker (ENG-7663): new surveys start with the
  // Workspace default kit. Self-hosted in E2E, so CSS has no plan gate.
  test("Custom CSS: brand kit and survey CSS reach the link survey", async ({ page, users }) => {
    const user = await users.create();
    const workspaceId = user.workspaceId;
    const kitName = `Acme ${Date.now()}`;
    // A second kit, available in every workspace, made the way "New brand kit" makes one. Seeded so the
    // test does not hang on the second-kit plan gate (a licence), which the kits route and integration tests cover.
    await prisma.brandKit.create({
      data: {
        organizationId: user.organizationId,
        name: kitName,
        styling: { allowStyleOverwrite: true, pageFont: true },
        availability: "all",
      },
    });
    await user.login();

    const kitCss = [
      '@import url("https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap");',
      ":root { --acme-ink: #10283a; --acme-brand: #1f5f8b; }",
      '[data-fb-part="headline"] { color: var(--acme-ink); font-weight: 600; }',
      '[data-fb-part="button-primary"] { background: var(--acme-brand); border-radius: 999px; }',
    ].join("\n");
    const surveyCss = '[data-fb-part="button-primary"] { background-color: rgb(200, 30, 60); }';
    const ink = "rgb(16, 40, 58)";
    const surveyButton = "rgb(200, 30, 60)";

    await test.step("A second kit's CSS styles the preview despite the removed @import", async () => {
      await openBrandKitEditor(page, user.organizationId, `Edit ${kitName}`);
      await openStylePanel(page, "Custom CSS");
      await page.getByLabel("Base CSS", { exact: true }).fill(kitCss);

      // The preview renders only CSS the server validated, so this also waits for validation.
      await expect(page.locator('#fbjs [data-fb-part="headline"]').first()).toHaveCSS("color", ink);
    });

    await test.step("The editor's one Save stores the kit's CSS with its styling", async () => {
      await saveBrandKit(page);
      // The removed @import is counted in the editor's one confirmation.
      await expect(page.getByText("Styling saved. 1 CSS rule was removed.")).toBeVisible();

      await page.reload();
      await openStylePanel(page, "Custom CSS");
      await expect(page.getByLabel("Base CSS", { exact: true })).toHaveValue(kitCss);
    });

    await test.step("The Appearance page's kit picker makes the kit the Workspace default", async () => {
      await page.goto(`/workspaces/${workspaceId}/settings/workspace/look`);
      const kit = page.getByRole("radio", { name: kitName });
      await clickUntil(
        page.locator("label").filter({ hasText: kitName }),
        () => kit.isChecked(),
        () => expect(kit).toBeChecked({ timeout: 5000 })
      );
      // Picking only changes the draft; the kit card's Save makes it the Workspace default.
      await page.getByRole("button", { name: "Save", exact: true }).first().click();
      await expect(
        page.getByText(`New surveys in this workspace now start with ${kitName}.`, { exact: false })
      ).toBeVisible();
    });

    let surveyId = "";
    await test.step("A new survey starts with the kit's CSS and adds its own", async () => {
      await page.goto(`/workspaces/${workspaceId}/surveys`);
      surveyId = await createSurveyFromScratch(page);
      await page.getByRole("button", { name: "Styling" }).click();
      await expect(page.getByRole("radio", { name: kitName })).toBeChecked();
      // Survey CSS follows the survey's other style overrides (ENG-3723).
      const addCustomStyles = page.getByRole("switch", { name: "Use custom styling for this survey" });
      await addCustomStyles.click();
      await page.getByRole("button", { name: /^Custom CSS/ }).click();
      await page.getByLabel("Survey base CSS", { exact: true }).fill(surveyCss);

      const preview = page.locator("#fbjs");
      const previewButton = preview.locator('[data-fb-part="button-primary"]').first();
      await expect(previewButton).toHaveCSS("background-color", surveyButton);
      await expect(preview.locator('[data-fb-part="headline"]').first()).toHaveCSS("color", ink);

      // Off, the survey's CSS stops applying while the kit's CSS stays; on again, it is back.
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
