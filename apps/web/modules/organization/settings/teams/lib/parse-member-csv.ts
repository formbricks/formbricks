import Papa from "papaparse";

/**
 * One CSV row keyed by its header. A cell the row does not have is `undefined`, not "": callers read
 * it through `readCell` (ENG-1596).
 */
export type BulkCsvRow = Record<string, string | undefined>;

export type TParsedMemberCsv = { ok: true; headers: string[]; rows: BulkCsvRow[] } | { ok: false };

/**
 * Reads the bulk-invite CSV: the first line names the columns, the delimiter is detected, empty lines are
 * skipped. A row with fewer or more cells than the header still parses (schema validation reports it);
 * a broken quote, or a file whose delimiter cannot be told, does not.
 */
export const parseMemberCsv = (text: string): TParsedMemberCsv => {
  const results = Papa.parse<BulkCsvRow>(text, { skipEmptyLines: true, header: true });
  // FieldMismatch (TooFewFields/TooManyFields) is non-fatal: the row still parses,
  // missing cells come back undefined and are caught by schema validation on import.
  if (results.errors.some((parseError) => parseError.type !== "FieldMismatch")) return { ok: false };
  return { ok: true, headers: results.meta.fields ?? [], rows: results.data };
};
