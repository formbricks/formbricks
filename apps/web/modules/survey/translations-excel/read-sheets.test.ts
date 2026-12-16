import { describe, expect, test } from "vitest";
import * as XLSX from "xlsx";
import { TRANSLATIONS_MAX_ROWS } from "./format";
import { readTranslationsBook } from "./read";
import { isLocatorHeader, sheetHasCell } from "./read-sheets";

/** A sheet in dense mode, as the upload parses workbooks. */
const sheetOf = (rows: unknown[][]): XLSX.WorkSheet => XLSX.utils.aoa_to_sheet(rows, { dense: true });

describe("sheetHasCell", () => {
  test("matches a cell by the text it shows, and never the sheet's own keys", () => {
    expect(sheetHasCell(sheetOf([["Question"], [" locator "]]), isLocatorHeader)).toBe(true);
    expect(sheetHasCell(sheetOf([[42]]), (text) => text === "42")).toBe(true);
    expect(sheetHasCell(sheetOf([["Question", "Type"]]), isLocatorHeader)).toBe(false);
    expect(sheetHasCell(sheetOf([["x"]]), (text) => text === "A1:A1")).toBe(false);
  });
});

describe("readTranslationsBook on another workbook", () => {
  test("tells it apart without reading a sheet with no header cell up to the row cap", () => {
    // Text past the translations row cap: reading the sheet into rows would refuse it as too large.
    const sheet = sheetOf([["Question", "Type"]]);
    XLSX.utils.sheet_add_aoa(sheet, [["A late note"]], { origin: { r: TRANSLATIONS_MAX_ROWS + 1, c: 0 } });
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, "Questions");

    expect(readTranslationsBook(book)).toEqual({ status: "not_translations", reason: "not_translations" });
  });
});
