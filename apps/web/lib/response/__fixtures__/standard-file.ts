import type { Readable } from "node:stream";
import type { TStandardExport, TStandardRows } from "../standard-export";
import { standardCsvStream, standardXlsxStream } from "../standard-export-files";

/** Reads a stream to the end. */
export const readStream = async (stream: Readable): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
};

/** Rows in the batches an export would hand over; `size` rows each. */
export async function* inBatches(
  rows: TStandardRows,
  size = rows.length || 1
): AsyncGenerator<TStandardRows> {
  for (let start = 0; start < rows.length; start += size) {
    // A real batch is a database read: hand control back to the event loop between batches.
    await Promise.resolve();
    yield rows.slice(start, start + size);
  }
}

/** The Standard export's CSV or Excel bytes for `headers` and `rows`, as the route streams them. */
export const standardFile = async (
  format: "csv" | "xlsx",
  headers: string[],
  rows: TStandardRows,
  batchSize?: number
): Promise<Buffer> =>
  readStream(
    (format === "csv" ? standardCsvStream : standardXlsxStream)(headers, inBatches(rows, batchSize))
  );

/** The file of an opened Standard export, written the way the route writes it. */
export const writeStandardExport = async (
  exported: Pick<TStandardExport, "headers" | "rows">,
  format: "csv" | "xlsx"
): Promise<Buffer> =>
  readStream((format === "csv" ? standardCsvStream : standardXlsxStream)(exported.headers, exported.rows()));
