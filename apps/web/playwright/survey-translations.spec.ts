import { createId } from "@paralleldrive/cuid2";
import { expect } from "@playwright/test";
import { randomInt } from "node:crypto";
import { type Page } from "playwright";
import * as xlsx from "xlsx";
import { prisma } from "@formbricks/database";
import { copyOptionsFrom } from "@formbricks/types/surveys/copied-options";
import { test } from "./lib/fixtures";
import { seedPublishedSurvey } from "./utils/seed";

const stamp = () => `${Date.now()}-${randomInt(1e6)}`;

const rowsOf = (path: string): { book: xlsx.WorkBook; rows: string[][] } => {
  const book = xlsx.readFile(path);
  const sheet = book.Sheets.Translations;
  if (!sheet) throw new Error("No Translations sheet");
  return {
    book,
    rows: xlsx.utils.sheet_to_json<string[]>(sheet, { header: 1, raw: false, defval: "" }),
  };
};

const writeRows = (path: string, book: xlsx.WorkBook, rows: string[][]) => {
  book.Sheets.Translations = xlsx.utils.aoa_to_sheet(rows);
  xlsx.writeFile(book, path);
};

const rowOf = (rows: string[][], locator: string): string[] => {
  const row = rows.find((candidate) => candidate[0] === locator);
  if (!row) throw new Error(`No row ${locator}`);
  return row;
};

const downloadTranslations = async (page: Page, path: string) => {
  const event = page.waitForEvent("download");
  await page.getByTestId("download-translations").click();
  const download = await event;
  await download.saveAs(path);
  return path;
};

const uploadTranslations = async (page: Page, path: string) => {
  await page.getByTestId("upload-translations-input").setInputFiles(path);
  const dialog = page.getByRole("dialog", { name: "Upload translations" });
  await expect(dialog).toBeVisible({ timeout: 30000 });
  return dialog;
};

const saveDraft = async (page: Page) => {
  const save = page.getByRole("button", { name: "Save as draft", exact: true });
  const saved = page.waitForResponse(
    (response) => response.request().method() === "PUT" && response.url().includes("/draft")
  );
  // The editor's preview panel can sit over the save button's center while the Language tab is
  // scrolled; a focused Enter submits the same form without depending on the hit target.
  await save.focus();
  await page.keyboard.press("Enter");
  expect((await saved).ok()).toBe(true);
  await expect(page.getByText("Changes saved.").last()).toBeVisible();
};

test.describe("Survey translations workbook", () => {
  test("downloads the survey, applies a translation, adds a language, and applies a source edit on request", async ({
    page,
    users,
  }) => {
    const run = stamp();
    const user = await users.create({
      email: `translations-${run}@example.com`,
      name: `translations-${run}`,
      workspaceName: `Translations ${run}`,
      skipSurveySeed: true,
    });
    if (!user.workspaceId) throw new Error("Workspace not seeded");
    const workspaceId = user.workspaceId;
    const blocks = [
      {
        id: createId(),
        name: "Block 1",
        elements: [
          {
            id: "open",
            type: "openText",
            headline: { default: "What should we improve?", "de-DE": "Was sollen wir verbessern?" },
            required: true,
            inputType: "text",
            charLimit: { enabled: false },
          },
        ],
      },
    ];
    const survey = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      name: `Translations ${run}`,
      status: "draft",
      elements: "none",
      data: {
        blocks,
        endings: [
          {
            id: createId(),
            type: "endScreen",
            headline: { default: "Thank you!", "de-DE": "Danke!" },
          },
        ],
        languages: {
          create: [
            {
              default: true,
              enabled: true,
              language: { create: { code: "en-US", workspaceId } },
            },
            {
              default: false,
              enabled: true,
              language: { create: { code: "de-DE", workspaceId } },
            },
          ],
        },
      },
    });

    await user.login();
    await page.goto(`/workspaces/${workspaceId}/surveys/${survey.id}/edit`);
    await page.getByText("Language").click();
    await expect(page.getByTestId("download-translations")).toBeVisible({ timeout: 30000 });

    const filePath = test.info().outputPath("translations.xlsx");
    await test.step("downloads a workbook with the survey's languages and texts", async () => {
      await downloadTranslations(page, filePath);
      const { rows } = rowsOf(filePath);
      const header = rows[0] ?? [];

      expect(header[0]).toBe("Locator");
      expect(header.some((cell) => cell.startsWith("English (en-US)"))).toBe(true);
      expect(header.some((cell) => cell.startsWith("German (de-DE)"))).toBe(true);
      expect(rowOf(rows, "survey > elements[open] > headline").slice(1, 3)).toEqual([
        "What should we improve?",
        "Was sollen wir verbessern?",
      ]);
    });

    await test.step("applies a translation and a new language column", async () => {
      const { book, rows } = rowsOf(filePath);
      const header = rows[0] ?? [];
      const de = header.findIndex((cell) => cell.startsWith("German"));
      const arabic = header.length;
      header.push("Arabic (ar-SA)");
      for (const row of rows.slice(1)) row.push("");
      const open = rowOf(rows, "survey > elements[open] > headline");
      open[de] = "Was können wir besser machen?";
      open[arabic] = "ما الذي يجب تحسينه؟";
      writeRows(filePath, book, rows);

      const dialog = await uploadTranslations(page, filePath);
      await expect(dialog.getByText("Was können wir besser machen?")).toBeVisible({ timeout: 30000 });
      // The preview names a language as the workbook header does: its English name, then its code.
      await expect(dialog.getByText(/Arabic \(Saudi Arabia\) \(ar-SA\)/).first()).toBeVisible();
      await dialog.getByTestId("translations-import-apply").click();
      await expect(page.getByText(/translations? applied/)).toBeVisible({ timeout: 30000 });
      await saveDraft(page);

      const updated = await prisma.survey.findUniqueOrThrow({
        where: { id: survey.id },
        include: { languages: { include: { language: true } } },
      });
      const updatedBlocks = updated.blocks as { elements: { headline: Record<string, string> }[] }[];
      expect(updatedBlocks[0]?.elements[0]?.headline["de-DE"]).toBe("Was können wir besser machen?");
      expect(updatedBlocks[0]?.elements[0]?.headline["ar-SA"]).toBe("ما الذي يجب تحسينه؟");
      expect(updated.languages.map(({ language }) => language.code)).toEqual(
        expect.arrayContaining(["en-US", "de-DE", "ar-SA"])
      );
    });

    await test.step("applies the source text only when the checkbox is ticked", async () => {
      const secondPath = test.info().outputPath("translations-source.xlsx");
      await downloadTranslations(page, secondPath);
      const first = rowsOf(secondPath);
      const header = first.rows[0] ?? [];
      const en = header.findIndex((cell) => cell.startsWith("English"));
      rowOf(first.rows, "survey > elements[open] > headline")[en] = "What should we build next?";
      writeRows(secondPath, first.book, first.rows);

      const dialog = await uploadTranslations(page, secondPath);
      await expect(dialog.getByTestId("translations-import-source")).toBeVisible({ timeout: 30000 });
      await dialog.getByLabel(/Also update the source text/).check();
      await dialog.getByTestId("translations-import-apply").click();
      await expect(page.getByText(/1 source text updated/)).toBeVisible({ timeout: 30000 });
      // Wait for the editor to render the applied source text before saving: a save fired in the same
      // tick can submit the copy the form last rendered.
      await expect(page.getByRole("heading", { name: "What should we build next?" }).first()).toBeVisible({
        timeout: 30000,
      });
      await saveDraft(page);

      const updated = await prisma.survey.findUniqueOrThrow({ where: { id: survey.id } });
      const updatedBlocks = updated.blocks as { elements: { headline: Record<string, string> }[] }[];
      expect(updatedBlocks[0]?.elements[0]?.headline.default).toBe("What should we build next?");
    });
  });

  test("leaves options carried forward to their source, and the copies follow it", async ({
    page,
    users,
  }) => {
    const run = stamp();
    const user = await users.create({
      email: `translations-carried-${run}@example.com`,
      name: `translations-carried-${run}`,
      workspaceName: `Translations carried ${run}`,
      skipSurveySeed: true,
    });
    if (!user.workspaceId) throw new Error("Workspace not seeded");
    const workspaceId = user.workspaceId;
    const single = {
      id: "single",
      type: "multipleChoiceSingle",
      headline: { default: "Which plan?", "de-DE": "Welcher Plan?" },
      required: true,
      shuffleOption: "none",
      choices: [
        { id: "basic", label: { default: "Basic", "de-DE": "Basis" } },
        { id: "pro", label: { default: "Pro", "de-DE": "Profi" } },
      ],
    };
    const ownOption = { id: "unsure", label: { default: "Not sure", "de-DE": "Unsicher" } };
    // "Which plans did you try?" carries forward the plan picked above (ENG-7427), as the editor sets it up.
    const ownOptionsOfMulti = { id: "multi", type: "multipleChoiceMulti", choices: [ownOption] };
    const multi = {
      id: "multi",
      type: "multipleChoiceMulti",
      headline: { default: "Which plans did you try?", "de-DE": "Welche Pläne hast du probiert?" },
      required: false,
      shuffleOption: "none",
      optionsCopiedFrom: "single",
      choices: copyOptionsFrom(single, ownOptionsOfMulti, {
        createId,
        keepOptionId: (id) => id === ownOption.id,
      }),
    };
    const survey = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      name: `Translations carried ${run}`,
      status: "draft",
      elements: "none",
      data: {
        blocks: [{ id: createId(), name: "Block 1", elements: [single, multi] }],
        endings: [{ id: createId(), type: "endScreen", headline: { default: "Thanks!", "de-DE": "Danke!" } }],
        languages: {
          create: [
            { default: true, enabled: true, language: { create: { code: "en-US", workspaceId } } },
            { default: false, enabled: true, language: { create: { code: "de-DE", workspaceId } } },
          ],
        },
      },
    });

    await user.login();
    await page.goto(`/workspaces/${workspaceId}/surveys/${survey.id}/edit`);
    await page.getByText("Language").click();
    await expect(page.getByTestId("download-translations")).toBeVisible({ timeout: 30000 });

    const filePath = test.info().outputPath("translations-carried.xlsx");
    await downloadTranslations(page, filePath);
    const { book, rows } = rowsOf(filePath);
    const carriedLocator = "survey > elements[multi] > choices[pro] > label";

    await test.step("lists the source's options and the question's own, not the carried copies", () => {
      expect(rows.map(([locator]) => locator)).toEqual(
        expect.arrayContaining([
          "survey > elements[single] > choices[pro] > label",
          "survey > elements[multi] > choices[unsure] > label",
        ])
      );
      expect(rows.map(([locator]) => locator)).not.toContain(carriedLocator);
    });

    await test.step("skips a carried row and carries the source's translation to the copy", async () => {
      const de = (rows[0] ?? []).findIndex((cell) => cell.startsWith("German"));
      rowOf(rows, "survey > elements[single] > choices[pro] > label")[de] = "Profi-Plan";
      const carriedRow = Array.from({ length: rows[0]?.length ?? 0 }, () => "");
      carriedRow[0] = carriedLocator;
      carriedRow[de] = "Ignoriert";
      rows.push(carriedRow);
      writeRows(filePath, book, rows);

      const dialog = await uploadTranslations(page, filePath);
      await expect(dialog.getByText("Profi-Plan")).toBeVisible({ timeout: 30000 });
      await expect(dialog.getByText(/carried forward from an earlier question/)).toBeVisible();
      await dialog.getByTestId("translations-import-apply").click();
      await expect(page.getByText(/translations? applied/)).toBeVisible({ timeout: 30000 });
      await saveDraft(page);

      const updated = await prisma.survey.findUniqueOrThrow({ where: { id: survey.id } });
      const labelOf = (elementId: string, choiceId: string) =>
        (
          updated.blocks as {
            elements: { id: string; choices?: { id: string; label: Record<string, string> }[] }[];
          }[]
        )
          .flatMap(({ elements }) => elements)
          .find(({ id }) => id === elementId)
          ?.choices?.find(({ id }) => id === choiceId)?.label;
      expect(labelOf("single", "pro")?.["de-DE"]).toBe("Profi-Plan");
      expect(labelOf("multi", "pro")?.["de-DE"]).toBe("Profi-Plan");
      expect(labelOf("multi", "unsure")?.["de-DE"]).toBe("Unsicher");
    });
  });
});
