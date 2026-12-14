import * as XLSX from "xlsx";
import { toCellText } from "./cell-text";

/**
 * The text-cell helpers shared by the survey Excel export and the translations workbook (ENG-4009): every
 * cell is a typed text cell in text format, so nothing in it is ever read as a formula or a number, and
 * nothing is prefixed with `'`, which xlsx would keep as part of the text.
 */

type TTypedTextCell = { t: "s"; v: string; z: "@" };

const textCell = (text: string, truncatedSuffix: string): TTypedTextCell => ({
  t: "s",
  v: toCellText(text, truncatedSuffix),
  z: "@",
});

/** A sheet of typed text cells only: never a formula, a number or a date, whatever the text looks like. */
export const toTextSheet = (rows: string[][], truncatedSuffix: string): XLSX.WorkSheet => {
  const sheet: XLSX.WorkSheet = {};
  let lastColumn = 0;
  rows.forEach((row, rowIndex) => {
    row.forEach((text, columnIndex) => {
      sheet[XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })] = textCell(text, truncatedSuffix);
    });
    lastColumn = Math.max(lastColumn, row.length - 1);
  });
  sheet["!ref"] = XLSX.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: Math.max(rows.length - 1, 0), c: lastColumn },
  });
  return sheet;
};
