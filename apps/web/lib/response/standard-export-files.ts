import { Readable } from "node:stream";
import { type TXlsxCell, streamXlsxSheet } from "@/lib/analysis-export/xlsx-writer";
import { toCsvRow } from "@/lib/utils/csv-cell";
import type { TStandardRows } from "./standard-export";

/** The sheet of the Standard export's Excel file, as it has always been named. */
export const STANDARD_XLSX_SHEET_NAME = "Response Data";

/**
 * The Standard export's CSV, written as the rows arrive: the header, then each row after an LF. Bytes as
 * they have always been: no byte-order mark, every text cell quoted and defanged against formulas, no
 * line ending after the last row. Memory holds one batch, and a slow reader holds the next one back.
 */
export const standardCsvStream = (
  headers: readonly string[],
  batches: AsyncIterable<TStandardRows>
): Readable => {
  async function* chunks(): AsyncGenerator<string> {
    yield toCsvRow(headers);
    for await (const batch of batches) {
      let chunk = "";
      for (const row of batch) chunk += `\n${toCsvRow(headers.map((header) => row[header]))}`;
      yield chunk;
    }
  }
  return Readable.from(chunks(), { objectMode: false });
};

async function* xlsxBatches(
  headers: readonly string[],
  batches: AsyncIterable<TStandardRows>
): AsyncGenerator<TXlsxCell[][]> {
  for await (const batch of batches) {
    yield batch.map((row) => headers.map((header) => row[header] ?? null));
  }
}

/**
 * The Standard export's Excel file, written as the rows arrive (`streamXlsxSheet`): text is a text cell
 * Excel never evaluates, numbers are numbers, a text over Excel's cell limit is cut and says so. Check
 * Excel's sheet limits first (`XLSX_LIMITS` against `responseCount + 1` rows and the header's width): past
 * them the stream fails half way, not at the start.
 */
export const standardXlsxStream = (
  headers: readonly string[],
  batches: AsyncIterable<TStandardRows>
): Readable =>
  streamXlsxSheet({
    sheetName: STANDARD_XLSX_SHEET_NAME,
    header: headers,
    batches: xlsxBatches(headers, batches),
  });
