import {
  MATCH,
  SURVEY,
  UPDATED_AT,
  VISIBILITY,
  WORKSPACE_ID,
  exportOf,
  found,
  importFile,
  mocks,
  sheetFile,
  t,
} from "./__mocks__/operations.excel-export-setup";
import { describe, expect, test } from "vitest";
import * as XLSX from "xlsx";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { toEarlierExcelExport } from "@/modules/survey/excel-export/__fixtures__/earlier-export";
import { editExcelExport, rowOf } from "@/modules/survey/excel-export/__fixtures__/edit-sheet";
import { createIcuTranslate } from "@/modules/survey/excel-export/__fixtures__/translate";
import { writeExcelExport } from "@/modules/survey/excel-export/write";
import { writeTranslationsWorkbook } from "@/modules/survey/translations-excel/write";

const EDITED_LATER = new Date("2026-11-06T11:00:00.000Z");

const readEvents = async (response: Response) =>
  (await response.text())
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as { type: string; [key: string]: unknown });

describe("streamSurveyImport: an Excel export of a survey the user may update", () => {
  test("is applied to that survey with no AI and offered as the Match, checked against the survey as exported", async () => {
    const bytes = editExcelExport(writeExcelExport({ survey: SURVEY, t, locale: "en-US" }), (rows) => {
      rows[rowOf(rows, "element.open.headline")][4] = "Was können wir besser machen?";
      return rows;
    });

    const response = await importFile(sheetFile(bytes));
    const events = await readEvents(response);

    expect(response.status).toBe(200);
    expect(mocks.assertOrganizationAIConfigured).not.toHaveBeenCalled();
    expect(mocks.findUpdatableSurvey).toHaveBeenCalledWith({
      surveyId: SURVEY.id,
      workspaceId: WORKSPACE_ID,
      actor: { type: "user", id: "user_1" },
    });
    // The survey the draft is written from has the sheet's text, and is written as the user sees it.
    const [{ survey: applied, visibility }] = mocks.exportFormbricksFile.mock.calls[0];
    expect(visibility).toBe(VISIBILITY);
    const open = (applied as TSurvey).blocks[0].elements[0] as unknown as { headline: unknown };
    expect(open.headline).toEqual({
      default: "What should we improve?",
      de: "Was können wir besser machen?",
    });
    expect(mocks.buildFormbricksFileMatch).toHaveBeenCalledWith(
      expect.objectContaining({ survey: SURVEY, exportedUpdatedAt: UPDATED_AT.toISOString() })
    );
    const done = events.find((event) => event.type === "done") as unknown as {
      match: unknown;
      report: { source: { kind: string }; issues: { code: string; params?: unknown }[] };
    };
    expect(done.match).toEqual(MATCH);
    expect(done.report.source.kind).toBe("excel_export");
    expect(done.report.issues[0]).toEqual({ code: "texts_updated", severity: "info", params: { count: 1 } });
  });

  test("is imported even where AI is off, since it needs none", async () => {
    const response = await importFile(exportOf(SURVEY));

    expect(response.status).toBe(200);
    expect(mocks.assertOrganizationAIConfigured).not.toHaveBeenCalled();
  });

  test("tells the Match the survey has responses, so the review lists what an Update would remove", async () => {
    mocks.findUpdatableSurvey.mockResolvedValue(found(SURVEY, true));

    await readEvents(await importFile(exportOf(SURVEY)));

    expect(mocks.buildFormbricksFileMatch).toHaveBeenCalledWith(
      expect.objectContaining({ hasResponses: true })
    );
  });

  test("of a survey changed since, is checked against the export time, so an Update asks before overwriting", async () => {
    const bytes = exportOf(SURVEY);
    mocks.findUpdatableSurvey.mockResolvedValue(found({ ...SURVEY, updatedAt: EDITED_LATER }));

    await readEvents(await importFile(bytes));

    expect(mocks.buildFormbricksFileMatch).toHaveBeenCalledWith(
      expect.objectContaining({ exportedUpdatedAt: UPDATED_AT.toISOString() })
    );
  });

  test("past the text cap is refused for its survey, without AI", async () => {
    const big = "x".repeat(32_000);
    const bytes = editExcelExport(writeExcelExport({ survey: SURVEY, t, locale: "en-US" }), (rows) => [
      ...rows,
      ...Array.from({ length: 200 }, (_, index) => ["", `q${index}`, "Free text", big]),
    ]);

    const response = await importFile(sheetFile(bytes));

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      invalid_params: [expect.objectContaining({ code: "document_limit_exceeded", identifier: "text_size" })],
    });
    expect(mocks.assertOrganizationAIConfigured).not.toHaveBeenCalled();
  });
});

describe("streamSurveyImport: a translations workbook", () => {
  test("is refused with a message pointing at the Language tab, before the AI gate", async () => {
    const bytes = writeTranslationsWorkbook({ survey: SURVEY, t, locale: "en-US" });

    const response = await importFile(sheetFile(bytes, "translations.xlsx"));

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      code: "translations_workbook_elsewhere",
      detail: "This is a translations file. Upload it from the survey editor's Language tab.",
    });
    expect(mocks.assertOrganizationAIConfigured).not.toHaveBeenCalled();
    expect(mocks.findUpdatableSurvey).not.toHaveBeenCalled();
  });
});

describe("streamSurveyImport: a broken translations workbook", () => {
  test("is still refused as translations when its Info sheet identifies it", async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Question", "Answer"]]), "Sheet1");
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ["Locator", "English (en)"],
        ["survey > welcomeCard > headline", "Welcome"],
      ]),
      "Translations"
    );
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["kind", "translations"]]), "Info");
    const bytes = new Uint8Array(
      XLSX.write(book, { type: "array", bookType: "xlsx", bookSST: true, compression: true })
    );

    const response = await importFile(sheetFile(bytes, "broken-translations.xlsx"));

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({ code: "translations_workbook_elsewhere" });
    expect(mocks.assertOrganizationAIConfigured).not.toHaveBeenCalled();
  });
});

describe("streamSurveyImport: an Excel export 6.2 wrote, of a survey the user may update (ENG-7065)", () => {
  const earlierOf = (bytes: Uint8Array) =>
    sheetFile(toEarlierExcelExport(bytes, { surveyId: SURVEY.id, updatedAt: UPDATED_AT.toISOString() }));

  test("is applied to that survey with no AI, every question kept, and checked against the survey as exported", async () => {
    const bytes = editExcelExport(writeExcelExport({ survey: SURVEY, t, locale: "en-US" }), (rows) => {
      rows[rowOf(rows, "element.open.headline")][4] = "Was können wir besser machen?";
      return rows;
    });

    const response = await importFile(earlierOf(bytes));
    const events = await readEvents(response);

    expect(response.status).toBe(200);
    expect(mocks.assertOrganizationAIConfigured).not.toHaveBeenCalled();
    expect(mocks.findUpdatableSurvey).toHaveBeenCalledWith(expect.objectContaining({ surveyId: SURVEY.id }));
    const [{ survey: applied }] = mocks.exportFormbricksFile.mock.calls[0];
    const elementIds = (survey: TSurvey) =>
      survey.blocks.flatMap((block) => block.elements.map(({ id }) => id));
    expect(elementIds(applied as TSurvey)).toEqual(elementIds(SURVEY));
    expect((applied as TSurvey).blocks[0].elements[0]).toMatchObject({
      headline: { default: "What should we improve?", de: "Was können wir besser machen?" },
    });
    expect(mocks.buildFormbricksFileMatch).toHaveBeenCalledWith(
      expect.objectContaining({ survey: SURVEY, exportedUpdatedAt: UPDATED_AT.toISOString() })
    );
    const done = events.find((event) => event.type === "done") as unknown as {
      report: { source: { kind: string } };
    };
    expect(done.report.source.kind).toBe("excel_export");
  });

  test("reads an added row's Type in the language its default marker names, whoever imports it", async () => {
    mocks.getUserLocaleOrDefault.mockResolvedValue("en-US");
    const germanT = createIcuTranslate("de-DE");
    const bytes = editExcelExport(
      writeExcelExport({ survey: SURVEY, t: germanT, locale: "de-DE" }),
      (rows) => [...rows, ["", "new_q", "Freitext", "New?", "Neu?", ""]]
    );

    await readEvents(await importFile(earlierOf(bytes)));

    const [{ survey: applied }] = mocks.exportFormbricksFile.mock.calls[0];
    const added = (applied as TSurvey).blocks
      .flatMap((block) => block.elements)
      .find(({ id }) => id === "new_q");
    expect(added).toMatchObject({ type: "openText", headline: { default: "New?", de: "Neu?" } });
  });

  test("reads the Type of a survey without languages in each locale whose Text header it has", async () => {
    // "Text" is the header 6.2 wrote in de-DE, en-US, ro-RO and sv-SE: an en-US importer still reads German.
    mocks.getUserLocaleOrDefault.mockResolvedValue("en-US");
    const germanT = createIcuTranslate("de-DE");
    const plain = { ...SURVEY, languages: [] };
    mocks.findUpdatableSurvey.mockResolvedValue(found(plain));
    const bytes = editExcelExport(
      writeExcelExport({ survey: plain, t: germanT, locale: "de-DE" }),
      (rows) => [...rows, ["", "new_q", "Freitext", "Neu?", ""]]
    );

    await readEvents(await importFile(earlierOf(bytes)));

    const [{ survey: applied }] = mocks.exportFormbricksFile.mock.calls[0];
    const added = (applied as TSurvey).blocks
      .flatMap((block) => block.elements)
      .find(({ id }) => id === "new_q");
    expect(added).toMatchObject({ type: "openText", headline: { default: "Neu?" } });
  });
});
