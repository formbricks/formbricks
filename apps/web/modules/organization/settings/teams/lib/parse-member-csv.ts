// The browser build: `csv-parse/sync` reaches for Node's global `Buffer`, which the browser does not have.
import { type Options, parse } from "csv-parse/browser/esm/sync";

/**
 * One CSV row keyed by its header. A cell the row does not have is `undefined`, not "": callers read
 * it through `readCell` (ENG-1596).
 */
export type BulkCsvRow = Record<string, string | undefined>;

export type TParsedMemberCsv = { ok: true; headers: string[]; rows: BulkCsvRow[] } | { ok: false };

// Comma first: on a tie it wins. The last two are the ASCII record and unit separators.
const DELIMITERS = [",", "\t", "|", ";", "\u001e", "\u001f"] as const;
const PREVIEW_RECORDS = 10;

// Quotes inside an unquoted cell are text, rows may be shorter or longer than the header, and a BOM is
// not part of the first header.
const BASE_OPTIONS: Options = { bom: true, relax_quotes: true, relax_column_count: true };

const isEmptyRecord = (record: string[]): boolean => record.length === 1 && record[0] === "";

/**
 * Picks the delimiter whose first ten lines split into the steadiest number of cells, two or more on
 * average: the rule the bulk invite used before (papaparse's), so a file that parsed then parses now.
 */
const guessDelimiter = (text: string): string | undefined => {
  let best: { delimiter: string; delta: number; average: number } | undefined;
  for (const delimiter of DELIMITERS) {
    let records: string[][];
    try {
      records = parse(text, { ...BASE_OPTIONS, delimiter, to: PREVIEW_RECORDS });
    } catch {
      continue;
    }
    const counted = records.filter((record) => !isEmptyRecord(record)).map((record) => record.length);
    if (counted.length === 0) continue;
    const delta = counted.slice(1).reduce((sum, count, index) => sum + Math.abs(count - counted[index]), 0);
    const average = counted.reduce((sum, count) => sum + count, 0) / counted.length;
    if (average > 1.99 && (!best || (delta <= best.delta && average > best.average))) {
      best = { delimiter, delta, average };
    }
  }
  return best?.delimiter;
};

/** A repeated header gets `_1`, `_2`… (skipping names the file already has), so no column is lost. */
const uniqueHeaders = (headers: string[]): string[] => {
  const taken = new Set(headers);
  const seen = new Map<string, number>();
  return headers.map((header) => {
    const count = seen.get(header);
    if (count === undefined) {
      seen.set(header, 1);
      return header;
    }
    let suffix = count;
    let renamed = `${header}_${suffix}`;
    while (taken.has(renamed)) {
      suffix++;
      renamed = `${header}_${suffix}`;
    }
    taken.add(renamed);
    seen.set(header, count + 1);
    return renamed;
  });
};

/**
 * Reads the bulk-invite CSV: the first line names the columns, the delimiter is detected, empty lines are
 * skipped. A row with fewer or more cells than the header still parses (schema validation reports it);
 * cells past the last header are dropped. A broken quote, or a file whose delimiter cannot be told, does
 * not parse.
 */
export const parseMemberCsv = (text: string): TParsedMemberCsv => {
  const delimiter = guessDelimiter(text);
  if (!delimiter) return { ok: false };

  let records: string[][];
  try {
    records = parse(text, { ...BASE_OPTIONS, delimiter, skip_empty_lines: true });
  } catch {
    return { ok: false };
  }

  const [headerRecord, ...dataRecords] = records;
  const headers = uniqueHeaders(headerRecord ?? []);
  const rows = dataRecords.map(
    (record): BulkCsvRow =>
      Object.fromEntries(headers.slice(0, record.length).map((header, index) => [header, record[index]]))
  );
  return { ok: true, headers, rows };
};
