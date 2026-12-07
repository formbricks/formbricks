import { parse } from "csv-parse/sync";
import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import {
  MAX_CSV_VALUES,
  createFeedbackCSVDataSchema,
  getTranslatedFeedbackSourceError,
} from "@/modules/ee/unify-feedback/sources/types";
import { CsvImportValidationError, parseCsvImportFile } from "./csv-file-import";

// ENG-1803: the CSV upload preview (createFeedbackCSVDataSchema) and the server import
// (parseCsvImportFile) must reject the same rows with the same error, or the preview accepts a file the
// import then refuses for a different reason. Both sides are driven through their public entry points with
// the same CSV text and the same csv-parse options.

const t = ((key: string, values?: Record<string, string>) =>
  values ? `${key}:${JSON.stringify(values)}` : key) as unknown as TFunction;

const parseCsv = (csv: string): Record<string, string>[] =>
  parse(csv, { columns: true, relax_column_count: true, skip_empty_lines: true });

const clientMessage = (csv: string): string | null => {
  const result = createFeedbackCSVDataSchema(t).safeParse(parseCsv(csv));
  if (result.success) return null;
  return result.error.issues.map((issue) => issue.message).join(" | ");
};

const serverMessage = async (csv: string): Promise<string | null> => {
  try {
    await parseCsvImportFile(new File([csv], "upload.csv", { type: "text/csv" }));
    return null;
  } catch (error) {
    if (!(error instanceof CsvImportValidationError)) throw error;
    return getTranslatedFeedbackSourceError(error.code, t, { row: error.row, max: error.max });
  }
};

const tooManyRows = [
  "submission_id,field_id",
  ...Array.from({ length: MAX_CSV_VALUES.RECORDS + 1 }, (_, i) => `sub-${i},q1`),
].join("\n");

describe("CSV row validation: upload preview and server import agree (ENG-1803)", () => {
  test.each([
    ["a valid file", "submission_id,field_id\nsub-1,q1\nsub-2,q2"],
    ["a header-only file", "submission_id,field_id\n"],
    ["too many rows", tooManyRows],
    ["an empty column header", "submission_id,\nsub-1,q1"],
    ["a short row", "submission_id,field_id\nsub-1,q1\nsub-2"],
    // Both checks fail here. The preview used to report the short row, the import the empty header.
    ["an empty column header and a short row", "submission_id,\nsub-1,q1\nsub-2"],
  ])("%s", async (_label, csv) => {
    const server = await serverMessage(csv);

    expect(clientMessage(csv)).toBe(server);
  });
});
