import { expect } from "@playwright/test";
import { test } from "./lib/fixtures";
import { gotoSurveyList } from "./lib/utils";
import * as helper from "./utils/helper";
import { createSurveyFromScratch } from "./utils/helper";
import { seedPublishedSurvey, seedResponse } from "./utils/seed";

// Uploads in the editor and on the survey link are answered by this mock, so no test here needs the
// workspace's real file storage.
test.beforeEach(async ({ page }) => {
  await helper.mockStorageUploads(page);
});

test.describe("Publishing a survey with errors", () => {
  test("counts the error, lists it, jumps to its field, and publishes once it is fixed", async ({
    page,
    users,
  }) => {
    const user = await users.create();
    await user.login();
    await gotoSurveyList(page, user.workspaceId);
    await createSurveyFromScratch(page);

    const headline = page.locator('[data-issue-field$=":headline"] .editor-input').first();
    const badge = page.getByRole("button", { name: helper.EDITOR_ERRORS_BADGE_NAME });
    const activate = page.getByRole("button", { name: "Activate", exact: true });
    const seededHeadline = "What would you like to know?";
    const previewHeadline = page
      .getByTestId("fb__surveys__auto-close-wrapper-test")
      .getByText(seededHeadline);

    await test.step("the editor and its preview show the survey, with no badge", async () => {
      // ENG-8246: the preview renders only once its renderer script has loaded, which can finish after the
      // fill below. Until then the old headline is absent from it, so the next step's wait for it to go would
      // pass at once, and Activate would be clicked before the edit reached the survey and check the unedited
      // one. The editor wait is the same guard `fillRichTextEditor` has: it loads its text after it mounts,
      // and a fill that lands before that is overwritten.
      await expect(headline).toHaveText(seededHeadline);
      await expect(previewHeadline).toBeVisible();
      await expect(badge).toBeHidden();
    });

    await test.step("an emptied question headline stops the publish and the badge counts it", async () => {
      await headline.fill("");
      // The live preview re-renders after the edit, and may move focus to its own first control when it is
      // done. Waiting for it to show the empty headline settles that before anything below is clicked, and
      // the editor reads the survey as it was when the edit settled.
      await expect(previewHeadline).toBeHidden();

      // Nothing is flagged before an attempt: errors show only after a refused Activate.
      await expect(badge).toBeHidden();

      await activate.click();
      await expect(badge).toHaveText("1 error found");
      await expect(activate).toHaveAttribute("aria-disabled", "true");
    });

    await test.step("the disabled Activate says why", async () => {
      // The click that was refused left the pointer on Activate, which closes its tooltip: leave and come back.
      await page.mouse.move(0, 0);
      await activate.hover();
      await expect(page.getByText("Please resolve all errors to activate the survey").first()).toBeVisible();
    });

    await test.step("the list can be opened and entered from the keyboard", async () => {
      await badge.focus();
      await page.keyboard.press("Enter");
      const list = page.getByRole("dialog", { name: "1 error found" });
      const firstError = list.getByRole("button", { name: "Enter a question" });
      await expect(firstError).toBeFocused();

      // The list is not closed by the first Tab, which stays inside it; Escape closes it.
      await page.keyboard.press("Tab");
      await expect(list).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(list).toBeHidden();
    });

    await test.step("the badge lists it, and the list goes to the field", async () => {
      await badge.hover();
      await page.getByRole("button", { name: "Enter a question" }).click();
      await expect(headline).toBeFocused();
    });

    await test.step("fixing it clears the badge and the survey publishes", async () => {
      await helper.fillRichTextEditor(page, "Question*", "How was it?");
      await expect(badge).toBeHidden();

      await helper.publishSurvey(page);
    });
  });
});

test.describe("Renaming an option on a live survey (ADR 0069)", () => {
  // A live survey with responses shows the caution alert in the menu bar (and an instance without file
  // storage a second alert), which at the default width wrap Save out of reach.
  test.use({ viewport: { width: 1920, height: 1080 } });

  test("an editor unlocks an option's text, renames it, and earlier answers still count on it", async ({
    page,
    users,
  }) => {
    const user = await users.create();
    await user.login();
    const workspaceId = user.workspaceId!;
    const headline = "Which fruit do you like?";
    const survey = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      elements: [
        {
          id: "fruit",
          type: "multipleChoiceSingle",
          headline: { default: headline },
          required: true,
          shuffleOption: "none",
          choices: [
            { id: "apple", label: { default: "Apple" } },
            // ADR 0069: Banana was once called Pear, so Pear is not free for another option.
            { id: "banana", label: { default: "Banana" }, earlierLabels: { default: ["Pear"] } },
          ],
        },
      ] as never,
    });
    await seedResponse({ surveyId: survey.id, data: { fruit: "Apple" } });

    const firstOption = page.locator("#choice-0");

    await test.step("the option's text is locked until the editor confirms the unlock", async () => {
      await page.goto(`/workspaces/${workspaceId}/surveys/${survey.id}/edit`);
      await expect(firstOption).toBeDisabled();

      await page.getByTestId("published-lock-optionText").first().click();
      await expect(page.getByText("Unlock this text?")).toBeVisible();
      await page.getByRole("button", { name: "Unlock", exact: true }).click();
      await expect(firstOption).toBeEnabled();
    });

    await test.step("a text another option had is refused on the option's own input", async () => {
      await firstOption.clear();
      await firstOption.pressSequentially("Pear");
      await expect(page.locator("#survey-preview").getByText("Pear", { exact: true })).toBeVisible();
      await page.locator("[data-save-button]").click();
      await expect(page.getByRole("button", { name: "1 error found" })).toBeVisible();
      await expect(
        page.getByText("“Pear” is or was the text of the option “Banana” in this question.", { exact: false })
      ).toBeVisible();
      await expect(page.getByRole("region", { name: /^Something went wrong/ })).toHaveCount(0);
    });

    await test.step("the renamed text saves", async () => {
      await firstOption.clear();
      await firstOption.pressSequentially("Green apple");
      // The option input hands its text to the editor after a short debounce; the preview shows it then.
      await expect(page.locator("#survey-preview").getByText("Green apple", { exact: true })).toBeVisible();
      await page.locator("[data-save-button]").click();
      await expect(page.getByText("Changes saved")).toBeVisible();
    });

    await test.step("the earlier answer still counts on the renamed option", async () => {
      await page.goto(`/workspaces/${workspaceId}/surveys/${survey.id}/summary`);
      await expect(page.getByText("Green apple", { exact: true })).toBeVisible();
      await expect(page.getByText("1 selection", { exact: true }).first()).toBeVisible();
      await expect(page.getByText("100%")).toBeVisible();
    });
  });
});
