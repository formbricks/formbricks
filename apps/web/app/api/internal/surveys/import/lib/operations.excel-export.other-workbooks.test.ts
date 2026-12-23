import {
  AI_GATE_CODE,
  SURVEY,
  UPDATED_AT,
  exportOf,
  importFile,
  mocks,
  sheetFile,
  t,
} from "./__mocks__/operations.excel-export-setup";
import { describe, expect, test } from "vitest";
import * as XLSX from "xlsx";
import { toEarlierExcelExport } from "@/modules/survey/excel-export/__fixtures__/earlier-export";
import { editExcelExport } from "@/modules/survey/excel-export/__fixtures__/edit-sheet";
import { writeExcelExport } from "@/modules/survey/excel-export/write";
import { SURVEY_IMPORT_SHEET_MAX_COLUMNS } from "@/modules/survey/import/limits";

/** The response went through the document lane: it reached the AI gate, and no survey was matched. */
const expectDocumentLane = async (response: Response) => {
  expect(response.status).toBe(403);
  await expect(response.json()).resolves.toMatchObject({ code: AI_GATE_CODE });
  expect(mocks.assertOrganizationAIConfigured).toHaveBeenCalledTimes(1);
  expect(mocks.exportFormbricksFile).not.toHaveBeenCalled();
  expect(mocks.buildFormbricksFileMatch).not.toHaveBeenCalled();
};

describe("streamSurveyImport: any other workbook goes to the document import", () => {
  test("a sheet that is merely named Translations is read as a document", async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Question", "Answer"]]), "Sheet1");
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([["Language", "German (de) — default"]]),
      "Translations"
    );
    const bytes = new Uint8Array(
      XLSX.write(book, { type: "array", bookType: "xlsx", bookSST: true, compression: true })
    );

    await expectDocumentLane(await importFile(sheetFile(bytes)));
  });

  test("an export of a survey the user may not update, the same as one of a survey that never existed", async () => {
    mocks.findUpdatableSurvey.mockResolvedValue(null);

    await expectDocumentLane(await importFile(exportOf(SURVEY)));
    expect(mocks.resolveV3SurveyResourceVisibility).not.toHaveBeenCalled();
  });

  test("an export 6.2 wrote, of a survey the user may not update, as this version's is", async () => {
    mocks.findUpdatableSurvey.mockResolvedValue(null);
    const bytes = toEarlierExcelExport(writeExcelExport({ survey: SURVEY, t, locale: "en-US" }), {
      surveyId: SURVEY.id,
      updatedAt: UPDATED_AT.toISOString(),
    });

    await expectDocumentLane(await importFile(sheetFile(bytes)));
    expect(mocks.findUpdatableSurvey).toHaveBeenCalledWith(expect.objectContaining({ surveyId: SURVEY.id }));
    expect(mocks.resolveV3SurveyResourceVisibility).not.toHaveBeenCalled();
  });

  test("an export past the text cap, of a survey the user may not update", async () => {
    mocks.findUpdatableSurvey.mockResolvedValue(null);
    const big = "x".repeat(32_000);
    const bytes = editExcelExport(writeExcelExport({ survey: SURVEY, t, locale: "en-US" }), (rows) => [
      ...rows,
      ...Array.from({ length: 200 }, (_, index) => ["", `q${index}`, "Free text", big]),
    ]);

    await expectDocumentLane(await importFile(sheetFile(bytes)));
  });

  test("an export this version can't read back, its key column cleared, without looking it up", async () => {
    const bytes = editExcelExport(writeExcelExport({ survey: SURVEY, t, locale: "en-US" }), (rows) =>
      rows.map(([, ...rest]) => ["", ...rest])
    );

    await expectDocumentLane(await importFile(sheetFile(bytes)));

    expect(mocks.findUpdatableSurvey).not.toHaveBeenCalled();
  });

  test("a workbook with no export sheet, without looking anything up", async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ["Question", "Type"],
        ["Q1?", "Text"],
      ]),
      "Sheet1"
    );
    const bytes = new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);

    await expectDocumentLane(await importFile(sheetFile(bytes, "questions.xlsx")));

    expect(mocks.findUpdatableSurvey).not.toHaveBeenCalled();
  });

  test("a workbook the document import refuses is refused after the AI gate, as on any spreadsheet", async () => {
    const book = XLSX.utils.book_new();
    const wide = Array.from({ length: SURVEY_IMPORT_SHEET_MAX_COLUMNS + 1 }, (_, column) => `C${column}`);
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([wide, wide]), "Sheet1");
    const bytes = new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);

    // With AI off, the gate answers first.
    await expectDocumentLane(await importFile(sheetFile(bytes, "wide.xlsx")));

    mocks.assertOrganizationAIConfigured.mockResolvedValue({ isInstanceConfigured: true });
    const response = await importFile(sheetFile(bytes, "wide.xlsx"));

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      invalid_params: [expect.objectContaining({ code: "document_limit_exceeded" })],
    });
  });
});
