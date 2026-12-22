import { expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { surveys } from "@/playwright/utils/mock";
import { test } from "./lib/fixtures";
import { gotoSurveyList } from "./lib/utils";
import { clickUntilVisible } from "./utils/click-until";
import * as helper from "./utils/helper";
import { createSurvey } from "./utils/helper";
import { type TStoredBlock, type TStoredI18n, plain, requireWorkspaceId } from "./utils/survey-fixtures";

// Uploads in the editor and on the survey link are answered by this mock, so no test here needs the
// workspace's real file storage.
test.beforeEach(async ({ page }) => {
  await helper.mockStorageUploads(page);
});

const labelsOf = (items: unknown): string[] =>
  (items as { label: TStoredI18n }[]).map((item) => plain(item.label.default));

test.describe("Survey authoring", () => {
  test("saves the welcome card, elements and German translation built in the editor", async ({
    page,
    users,
  }) => {
    const user = await users.create();
    await user.login();
    const workspaceId = requireWorkspaceId(user);
    const params = surveys.createAndSubmit;
    const german = surveys.germanCreate;
    let surveyId = "";

    await test.step("add English and German to the workspace", async () => {
      await page.goto(`/workspaces/${workspaceId}/settings/workspace/languages`);
      for (const [search, name, match] of [
        ["Eng", "English", 0],
        ["German", "German", 1],
      ] as const) {
        // The page paints "Edit languages" before it hydrates, and a first click that lands earlier is dropped.
        const addLanguage = page.getByRole("button", { name: "Add language" });
        await clickUntilVisible(page.getByRole("button", { name: "Edit languages" }), addLanguage);
        await addLanguage.click();
        await page.getByRole("button", { name: "Select" }).click();
        await page.getByRole("textbox", { name: "Search items" }).fill(search);
        await page.getByText(name, { exact: true }).nth(match).click();
        await page.getByRole("button", { name: "Save changes" }).click();
        // The form leaves edit mode only once the save is stored.
        await expect(page.getByRole("button", { name: "Edit languages" })).toBeVisible();
      }
    });

    await test.step("build the survey", async () => {
      await gotoSurveyList(page, workspaceId);
      surveyId = await createSurvey(page, params);
    });

    await test.step("turn on translations and translate it into German", async () => {
      await page.getByText("Language").click();
      const translationsToggle = page.locator("#activate-translations-toggle");
      await expect(translationsToggle).toBeVisible();
      if ((await translationsToggle.getAttribute("aria-checked")) !== "true") {
        await translationsToggle.click();
        await expect(translationsToggle).toHaveAttribute("aria-checked", "true");
      }
      // A survey without a default language asks for one first.
      const defaultLanguageSelect = page.locator("button", { hasText: "Select language" });
      if (await defaultLanguageSelect.isVisible()) {
        await defaultLanguageSelect.click();
        await page.getByText("English (en)", { exact: true }).click();
        await page.getByRole("button", { name: "Set default language" }).click();
      }
      await page
        .getByRole("row", { name: /German/ })
        .getByRole("switch")
        .click();

      await page.getByRole("cell", { name: "German", exact: true }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await helper.fillModalRichTranslation(page, "welcomeCard.headline", german.welcomeCard.headline);
      await helper.fillModalTranslation(page, "welcomeCard.buttonLabel", german.welcomeCard.buttonLabel);
      await helper.fillModalRichTranslation(
        page,
        "blocks.0.elements.0.headline",
        german.openTextQuestion.question
      );
      await helper.fillModalTranslation(
        page,
        "blocks.0.elements.0.placeholder",
        german.openTextQuestion.placeholder
      );
      await helper.fillModalTranslation(page, "blocks.0.buttonLabel", german.next);
      await helper.fillModalRichTranslation(
        page,
        "blocks.1.elements.0.headline",
        german.singleSelectQuestion.question
      );
      await helper.fillModalTranslation(page, "blocks.3.elements.0.rows.0.label", german.matrix.rows[0]);
      // A survey publishes only with every text translated: give the rest a German placeholder.
      for (const row of await page.locator('[data-testid^="translation-row-"]').all()) {
        const path = (await row.getAttribute("data-testid"))!.replace("translation-row-", "");
        const editor = row.locator(".editor-input");
        if ((await editor.count()) > 0) {
          if (!(await editor.first().innerText()).trim()) {
            await helper.fillModalRichTranslation(page, path, `DE ${path}`);
          }
        } else if (!(await row.locator("input").inputValue())) {
          await helper.fillModalTranslation(page, path, `DE ${path}`);
        }
      }
      await page.getByRole("button", { name: "Save" }).click();
    });

    await test.step("publish it as a link survey and share its German link", async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.locator("#howToSendCardTrigger").click();
      await page.locator("#howToSendCardOption-link").click();
      await helper.publishSurvey(page);

      await page.getByLabel("Select language").click();
      await page.getByText("German").click();
      await page.getByLabel("Copy survey link to clipboard").click();
      const germanSurveyUrl = new URL((await page.evaluate("navigator.clipboard.readText()")) as string);
      expect(germanSurveyUrl.pathname).toBe(`/s/${surveyId}`);
      expect(germanSurveyUrl.searchParams.get("lang")).toMatch(/^de/);
    });

    await test.step("the saved survey has what was built", async () => {
      const saved = await prisma.survey.findUniqueOrThrow({
        where: { id: surveyId },
        select: {
          type: true,
          status: true,
          welcomeCard: true,
          blocks: true,
          languages: { select: { default: true, enabled: true, language: { select: { code: true } } } },
        },
      });
      expect(saved.type).toBe("link");
      expect(saved.status).toBe("inProgress");

      const languages = saved.languages.map(({ language, ...rest }) => ({ code: language.code, ...rest }));
      expect(languages).toEqual(
        expect.arrayContaining([
          { code: expect.stringMatching(/^en/), default: true, enabled: true },
          { code: expect.stringMatching(/^de/), default: false, enabled: true },
        ])
      );
      const de = languages.find((language) => language.code.startsWith("de"))!.code;

      const welcomeCard = saved.welcomeCard as {
        enabled: boolean;
        headline: TStoredI18n;
        subheader: TStoredI18n;
        buttonLabel: TStoredI18n;
      };
      expect(welcomeCard.enabled).toBe(true);
      expect(plain(welcomeCard.headline.default)).toBe(params.welcomeCard.headline);
      expect(plain(welcomeCard.headline[de])).toBe(german.welcomeCard.headline);
      expect(plain(welcomeCard.subheader.default)).toBe(params.welcomeCard.description);
      expect(welcomeCard.buttonLabel[de]).toBe(german.welcomeCard.buttonLabel);

      const blocks = saved.blocks as unknown as TStoredBlock[];
      const [openText, singleSelect, pictureSelection, matrix, ranking] = blocks.map(
        (block) => block.elements[0]
      );
      expect(blocks.map((block) => block.elements.map((element) => element.type))).toEqual([
        [TSurveyElementTypeEnum.OpenText],
        [TSurveyElementTypeEnum.MultipleChoiceSingle],
        [TSurveyElementTypeEnum.PictureSelection],
        [TSurveyElementTypeEnum.Matrix],
        [TSurveyElementTypeEnum.Ranking],
      ]);

      expect(plain(openText.headline.default)).toBe(params.openTextQuestion.question);
      expect(plain(openText.headline[de])).toBe(german.openTextQuestion.question);
      expect(plain((openText.subheader as TStoredI18n).default)).toBe(params.openTextQuestion.description);
      expect(openText.placeholder).toEqual({
        default: params.openTextQuestion.placeholder,
        [de]: german.openTextQuestion.placeholder,
      });
      expect(blocks[0].buttonLabel?.[de]).toBe(german.next);

      expect(plain(singleSelect.headline.default)).toBe(params.singleSelectQuestion.question);
      expect(plain(singleSelect.headline[de])).toBe(german.singleSelectQuestion.question);
      expect(plain((singleSelect.subheader as TStoredI18n).default)).toBe(
        params.singleSelectQuestion.description
      );
      expect(labelsOf(singleSelect.choices)).toEqual([...params.singleSelectQuestion.options, "Other"]);
      expect((singleSelect.choices as { id: string }[]).at(-1)?.id).toBe("other");

      expect(plain(pictureSelection.headline.default)).toBe(params.pictureSelectQuestion.question);
      const pictures = pictureSelection.choices as { imageUrl: string; imageAltText?: TStoredI18n }[];
      expect(pictures).toHaveLength(2);
      expect(pictures.every((picture) => picture.imageUrl.length > 0)).toBe(true);
      expect(pictures[0].imageAltText?.default).toBe(params.pictureSelectQuestion.firstChoiceAltText);

      expect(plain(matrix.headline.default)).toBe(params.matrix.question);
      expect(labelsOf(matrix.rows)).toEqual(params.matrix.rows);
      expect(labelsOf(matrix.columns)).toEqual(params.matrix.columns);
      expect(plain((matrix.rows as { label: TStoredI18n }[])[0].label[de])).toBe(german.matrix.rows[0]);

      expect(plain(ranking.headline.default)).toBe(params.ranking.question);
      expect(labelsOf(ranking.choices)).toEqual([...params.ranking.choices, "Other"]);
      expect((ranking.choices as { id: string }[]).at(-1)?.id).toBe("other");
    });
  });
});
