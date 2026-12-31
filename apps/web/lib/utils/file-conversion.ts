import { toCsvRow } from "./csv-cell";

// The cell helpers live in `csv-cell.ts`, which the browser can import too; re-exported for callers here.
export { sanitizeFormulaInjection, toCsvLine, toCsvRow, type TCsvCell } from "./csv-cell";

/**
 * A CSV file: a header line of `fields`, then one line per row with each row's cells read by field name,
 * lines joined with LF. Cells are written by `toCsvRow`: strings quoted and defanged against formula
 * injection, numbers bare, a missing cell empty. Labels are defanged on render only, so two fields whose
 * labels collide once defanged still read their own cells.
 */
export const convertToCsv = (
  fields: readonly string[],
  jsonData: Record<string, string | number>[]
): string =>
  [toCsvRow(fields), ...jsonData.map((row) => toCsvRow(fields.map((field) => row[field])))].join("\n");
