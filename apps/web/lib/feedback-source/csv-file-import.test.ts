import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import { createFeedbackCSVDataSchema } from "@/modules/ee/unify-feedback/sources/parse-feedback-csv";
import {
  CSV_AT_LEAST_ONE_ROW_ERROR_CODE,
  CSV_EMPTY_COLUMN_HEADERS_ERROR_CODE,
  CSV_FILES_ONLY_ERROR_CODE,
  CSV_FILE_TOO_LARGE_ERROR_CODE,
  CSV_INCONSISTENT_COLUMNS_ERROR_CODE,
  CSV_MAX_RECORDS_ERROR_CODE,
  MAX_CSV_VALUES,
  getTranslatedFeedbackSourceError,
} from "@/modules/ee/unify-feedback/sources/types";
import { CsvImportValidationError, type TCsvImportErrorCode, parseCsvImportFile } from "./csv-file-import";

const createFile = (name: string, content: string, type = "text/csv", size?: number) => {
  const file = new File([content], name, { type });

  if (size !== undefined) {
    Object.defineProperty(file, "size", { value: size });
  }

  return file;
};

const expectCsvValidationError = async (file: File, code: TCsvImportErrorCode) => {
  await expect(parseCsvImportFile(file)).rejects.toMatchObject({
    name: "CsvImportValidationError",
    code,
  } satisfies Partial<CsvImportValidationError>);
};

describe("parseCsvImportFile", () => {
  test("accepts a CSV larger than 14MB and under the 15MB cap", async () => {
    const file = createFile(
      "large.csv",
      "submission_id,field_id,field_type,response_value\nsub-0,question,text,Great experience",
      "text/csv",
      14 * 1024 * 1024
    );

    expect(file.size).toBeGreaterThanOrEqual(14 * 1024 * 1024);
    expect(file.size).toBeLessThanOrEqual(MAX_CSV_VALUES.FILE_SIZE);

    const { rows } = await parseCsvImportFile(file);

    expect(rows).toHaveLength(1);
    expect(rows[0].submission_id).toBe("sub-0");
  });

  test("rejects a non-CSV file", async () => {
    await expectCsvValidationError(
      createFile("large.json", "{}", "application/json"),
      CSV_FILES_ONLY_ERROR_CODE
    );
  });

  test("rejects a CSV larger than 15MB before parsing", async () => {
    const file = createFile(
      "large.csv",
      "submission_id,field_id\nsub-0,q1",
      "text/csv",
      MAX_CSV_VALUES.FILE_SIZE + 1
    );

    await expectCsvValidationError(file, CSV_FILE_TOO_LARGE_ERROR_CODE);
  });

  test("rejects an empty CSV", async () => {
    await expectCsvValidationError(
      createFile("empty.csv", "submission_id,field_id\n"),
      CSV_AT_LEAST_ONE_ROW_ERROR_CODE
    );
  });

  test("rejects a CSV over the record cap", async () => {
    const rows = Array.from(
      { length: MAX_CSV_VALUES.RECORDS + 1 },
      (_, index) => `sub-${index.toString()},q1`
    );
    const file = createFile("too-many.csv", ["submission_id,field_id", ...rows].join("\n"));

    await expectCsvValidationError(file, CSV_MAX_RECORDS_ERROR_CODE);
  });

  test("rejects empty headers", async () => {
    const file = createFile("empty-header.csv", "submission_id,\nsub-1,q1");

    await expectCsvValidationError(file, CSV_EMPTY_COLUMN_HEADERS_ERROR_CODE);
  });

  test("rejects inconsistent row columns", async () => {
    const file = createFile("inconsistent.csv", "submission_id,field_id\nsub-1,q1\nsub-2");

    await expect(parseCsvImportFile(file)).rejects.toMatchObject({
      code: CSV_INCONSISTENT_COLUMNS_ERROR_CODE,
      row: 2,
    });
  });
});

// ENG-1803: the upload preview (createFeedbackCSVDataSchema) and the server import (parseCsvImportFile)
// must reject the same CSV with the same error, so a file the preview accepts is not refused on import
// with a different reason, and the two rule sets cannot drift apart again.
describe("parseCsvImportFile and the preview schema agree", () => {
  const t = ((key: string, values?: Record<string, string>) =>
    values ? `${key}:${JSON.stringify(values)}` : key) as unknown as TFunction;

  const getPreviewMessage = (csv: string): string | undefined =>
    createFeedbackCSVDataSchema(t).safeParse(csv).error?.issues[0].message;

  const getServerMessage = async (csv: string): Promise<string | undefined> =>
    parseCsvImportFile(createFile("data.csv", csv)).then(
      () => undefined,
      (error: CsvImportValidationError) =>
        getTranslatedFeedbackSourceError(error.code, t, { row: error.row, max: error.max })
    );

  const overTheCap = [
    "submission_id,field_id",
    ...Array.from({ length: MAX_CSV_VALUES.RECORDS + 1 }, (_, i) => `sub-${i.toString()},q1`),
  ].join("\n");

  test.each([
    ["valid", "submission_id,field_id\nsub-1,q1\nsub-2,q2", undefined],
    ["empty trailing cell", "submission_id,value\nsub-1,", undefined],
    ["header named __proto__", "submission_id,__proto__\nsub-1,x", undefined],
    [
      "single short row",
      "submission_id,value\nsub-1",
      'workspace.unify.csv_inconsistent_columns:{"row":"1"}',
    ],
    ["header only", "submission_id,field_id\n", "workspace.unify.csv_at_least_one_row"],
    [
      "over the record cap",
      overTheCap,
      `workspace.unify.csv_max_records:${JSON.stringify({ max: MAX_CSV_VALUES.RECORDS.toLocaleString() })}`,
    ],
    ["empty header", "submission_id,\nsub-1,q1", "workspace.unify.csv_empty_column_headers"],
    [
      "inconsistent columns",
      "submission_id,field_id\nsub-1,q1\nsub-2",
      'workspace.unify.csv_inconsistent_columns:{"row":"2"}',
    ],
    [
      "empty header and inconsistent columns",
      "submission_id,,field_id\nsub-1,x,q1\nsub-2,y",
      "workspace.unify.csv_empty_column_headers",
    ],
  ])("%s", async (_label, csv, expectedMessage) => {
    expect(getPreviewMessage(csv)).toBe(expectedMessage);
    expect(await getServerMessage(csv)).toBe(expectedMessage);
  });
});
