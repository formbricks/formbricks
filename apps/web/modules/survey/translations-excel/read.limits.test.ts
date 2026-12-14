import { describe, expect, test, vi } from "vitest";
import * as XLSX from "xlsx";
import { SurveyImportInputError } from "@/modules/survey/import/core/errors";
import { TRANSLATIONS_SHEET } from "./format";
import { translationsFromBook } from "./read";
import { TranslationsFileError } from "./types";

// The real caps take a workbook of 50,000 rows or millions of characters to reach; lowered here, each
// side of the boundary is a small sheet. The reader reads them by import, so the mock is what it checks.
vi.mock("./format", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./format")>()),
  TRANSLATIONS_MAX_ROWS: 4,
}));
vi.mock("@/modules/survey/excel-export/limits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/survey/excel-export/limits")>()),
  EXCEL_EXPORT_IMPORT_MAX_TEXT_CHARS: 200,
}));

const HEADER = ["Locator", "English (en) — default", "German (de)"];

const bookOf = (rows: string[][]) => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), TRANSLATIONS_SHEET);
  const bytes = new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx", bookSST: true }));
  return XLSX.read(bytes, { type: "array", dense: true });
};

const textRows = (count: number) =>
  Array.from({ length: count }, (_, index) => [`survey > elements[e${index}] > headline`, "Hi", "Hallo"]);

const refusalOf = (rows: string[][]) => {
  try {
    translationsFromBook(bookOf(rows));
  } catch (error) {
    if (error instanceof TranslationsFileError) return error.reason;
    if (error instanceof SurveyImportInputError)
      return error.invalidParams.map(({ identifier }) => identifier);
    throw error;
  }
  return null;
};

describe("translationsFromBook: the translations sheet's caps", () => {
  test("reads a sheet with as many rows as the cap allows, and refuses one more", () => {
    // The header is a row of the sheet too: the cap counts every row up to the last filled one.
    expect(translationsFromBook(bookOf([HEADER, ...textRows(3)])).rows).toHaveLength(3);
    expect(refusalOf([HEADER, ...textRows(4)])).toEqual(["rows"]);
  });

  test("reads cells up to the text budget, and refuses the file one character past it", () => {
    // The headers, the locator and the English cell count against the budget too; German fills the rest.
    const locator = "survey > elements[e0] > headline";
    const used = HEADER.join("").length + locator.length + 2;
    const atBudget = "x".repeat(200 - used);

    expect(translationsFromBook(bookOf([HEADER, [locator, "Hi", atBudget]])).rows).toHaveLength(1);
    expect(refusalOf([HEADER, [locator, "Hi", `${atBudget}x`]])).toBe("too_large");
  });
});
