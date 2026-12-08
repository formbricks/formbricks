/**
 * @vitest-environment jsdom
 */
import { describe, expect, test } from "vitest";
import * as XLSX from "xlsx";
import { editExcelExport } from "@/modules/survey/excel-export/__fixtures__/edit-sheet";
import { createIcuTranslate } from "@/modules/survey/excel-export/__fixtures__/translate";
import { EXCEL_EXPORT_META_SHEET } from "@/modules/survey/excel-export/format";
import { writeExcelExport } from "@/modules/survey/excel-export/write";
import { openZipArchive } from "@/modules/survey/import/core/zip";
import { EVERY_TEXT_SURVEY } from "@/modules/survey/lib/__fixtures__/every-text-survey";
import { writeTranslationsWorkbook } from "@/modules/survey/translations-excel/write";
import { getExcelExportArchiveKind, getExcelExportFileKind } from "./excel-export-file";

const t = createIcuTranslate("en-US");
const exported = () => writeExcelExport({ survey: EVERY_TEXT_SURVEY, t, locale: "en-US" });
const isExport = (bytes: Uint8Array) => getExcelExportArchiveKind(openZipArchive(bytes)) === "export";

/** The export with its meta sheet's rows changed by `edit`, written the way another app might save it. */
const editMeta = (
  bytes: Uint8Array,
  edit: (rows: string[][]) => string[][],
  options: XLSX.WritingOptions = { bookSST: true }
): Uint8Array => {
  const book = XLSX.read(bytes, { type: "array" });
  const rows = XLSX.utils.sheet_to_json<string[]>(book.Sheets[EXCEL_EXPORT_META_SHEET], {
    header: 1,
    raw: false,
    defval: "",
  });
  book.Sheets[EXCEL_EXPORT_META_SHEET] = XLSX.utils.aoa_to_sheet(edit(rows));
  return new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx", ...options }) as Buffer);
};

const workbookOf = (sheets: Record<string, string[][]>): Uint8Array => {
  const book = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
  }
  return new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);
};

const setCell = (rows: string[][], row: number, column: number, text: string) =>
  rows.map((cells, index) =>
    index === row ? cells.map((cell, at) => (at === column ? text : cell)) : cells
  );

describe("getExcelExportArchiveKind: this version's export", () => {
  test("tells an Excel export, as written and as re-saved with its texts edited", () => {
    expect(isExport(exported())).toBe(true);
    expect(isExport(editExcelExport(exported(), (rows) => rows.slice(0, 3)))).toBe(true);
  });

  test("reads the meta sheet whether its texts are shared strings or inline", () => {
    expect(isExport(editMeta(exported(), (rows) => rows, { bookSST: false }))).toBe(true);
  });

  test("tells apart a workbook without the meta sheet, or with a valid one first", () => {
    expect(isExport(workbookOf({ Sheet1: [["Question", "Type"]] }))).toBe(false);
    const book = XLSX.read(exported(), { type: "array" });
    const metaRows = XLSX.utils.sheet_to_json<string[]>(book.Sheets[EXCEL_EXPORT_META_SHEET], {
      header: 1,
      raw: false,
      defval: "",
    });
    expect(isExport(workbookOf({ Questions: [["key"]], [EXCEL_EXPORT_META_SHEET]: metaRows }))).toBe(true);
    expect(isExport(workbookOf({ [EXCEL_EXPORT_META_SHEET]: metaRows, Questions: [["key"]] }))).toBe(false);
    expect(isExport(workbookOf({ Questions: [["Question"]], [EXCEL_EXPORT_META_SHEET]: metaRows }))).toBe(
      false
    );
  });

  test("tells apart an export whose texts sheet lost its key column", () => {
    expect(isExport(editExcelExport(exported(), (rows) => rows.map(([, ...rest]) => ["", ...rest])))).toBe(
      false
    );
  });

  test("tells apart a meta sheet of another format, with a label missing or moved, or no survey id", () => {
    expect(isExport(editMeta(exported(), (rows) => setCell(rows, 0, 1, "3")))).toBe(false);
    // 6.2's export, format 1: the survey id and export time, no column map.
    expect(
      isExport(
        editMeta(exported(), () => [
          ["surveyId", "clsurvey0000000000000001"],
          ["updatedAt", "2026-11-01T00:00:00.000Z"],
          ["format", "1"],
        ])
      )
    ).toBe(false);
    expect(isExport(editMeta(exported(), (rows) => setCell(rows, 2, 0, "header")))).toBe(false);
    expect(isExport(editMeta(exported(), (rows) => rows.slice(0, 5)))).toBe(false);
    expect(isExport(editMeta(exported(), (rows) => [rows[1], rows[0], ...rows.slice(2)]))).toBe(false);
    expect(isExport(editMeta(exported(), (rows) => setCell(rows, 5, 1, "")))).toBe(false);
    expect(isExport(editMeta(exported(), (rows) => setCell(rows, 5, 1, "../surveys")))).toBe(false);
  });
});

describe("getExcelExportArchiveKind", () => {
  const META_62 = [
    ["surveyId", "clsurvey0000000000000001"],
    ["updatedAt", "2026-11-01T00:00:00.000Z"],
    ["format", "1"],
  ];
  const kindOf = (bytes: Uint8Array) => getExcelExportArchiveKind(openZipArchive(bytes));

  test("tells this version's export, an export 6.2 wrote, and any other workbook apart", () => {
    expect(kindOf(exported())).toBe("export");
    expect(kindOf(editMeta(exported(), () => META_62))).toBe("earlier_export");
    // A sheet named like the meta sheet but laid out as neither.
    expect(
      kindOf(
        editMeta(exported(), () => [
          ["surveyId", "x"],
          ["updatedAt", ""],
          ["kind", "1"],
        ])
      )
    ).toBe("other");
    expect(kindOf(workbookOf({ Sheet1: [["Question", "Type"]] }))).toBe("other");
  });
});

describe("getExcelExportArchiveKind: the translations workbook", () => {
  const translations = () => writeTranslationsWorkbook({ survey: EVERY_TEXT_SURVEY, t, locale: "en-US" });
  const kindOf = (bytes: Uint8Array) => getExcelExportArchiveKind(openZipArchive(bytes));

  test("tells a translations workbook by its Locator column and default marker", () => {
    expect(kindOf(translations())).toBe("translations");
  });

  test("tells it by the Info sheet even when the Translations sheet was renamed", () => {
    const book = XLSX.read(translations(), { type: "array" });
    const sheet = book.Sheets.Translations;
    if (!sheet) throw new Error("No Translations sheet");
    book.Sheets["Translate me"] = sheet;
    delete book.Sheets.Translations;
    book.SheetNames = book.SheetNames.map((name) => (name === "Translations" ? "Translate me" : name));
    const renamed = new Uint8Array(
      XLSX.write(book, { type: "buffer", bookType: "xlsx", bookSST: true }) as Buffer
    );

    expect(kindOf(renamed)).toBe("translations");
  });

  test("tells it by the named Translations sheet below a cover sheet, with its Info sheet removed", () => {
    const book = XLSX.read(translations(), { type: "array" });
    const translationsSheet = book.Sheets.Translations;
    const infoSheet = book.Sheets.Info;
    if (!translationsSheet || !infoSheet) throw new Error("fixture sheets missing");
    // A cover sheet inserted first, and the optional Info sheet removed: only the sheet's name is left.
    book.SheetNames.unshift("Cover");
    book.Sheets.Cover = XLSX.utils.aoa_to_sheet([["Translations for the launch survey"]]);
    book.SheetNames = book.SheetNames.filter((name) => name !== "Info");
    delete book.Sheets.Info;
    const covered = new Uint8Array(
      XLSX.write(book, { type: "buffer", bookType: "xlsx", bookSST: true }) as Buffer
    );

    expect(kindOf(covered)).toBe("translations");
  });

  test("does not call a survey export or a random Locator sheet a translations file", () => {
    expect(kindOf(exported())).toBe("export");
    expect(kindOf(workbookOf({ Sheet1: [["Locator"], ["Just a note"]] }))).toBe("other");
  });
});

describe("getExcelExportFileKind", () => {
  test("reads a picked file, and answers any other workbook for one that is not a workbook", async () => {
    expect(await getExcelExportFileKind(new Blob([exported()]))).toBe("export");
    expect(
      await getExcelExportFileKind(
        new Blob([
          // A copy, on an ArrayBuffer: a Blob takes no view of a shared buffer.
          new Uint8Array(
            editMeta(exported(), () => [
              ["surveyId", "s"],
              ["updatedAt", ""],
              ["format", "1"],
            ])
          ),
        ])
      )
    ).toBe("earlier_export");
    expect(await getExcelExportFileKind(new Blob(["not a zip"]))).toBe("other");
  });
});
