import "server-only";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import {
  CSV_AT_LEAST_ONE_ROW_ERROR_CODE,
  CSV_EMPTY_COLUMN_HEADERS_ERROR_CODE,
  CSV_FILES_ONLY_ERROR_CODE,
  CSV_FILE_TOO_LARGE_ERROR_CODE,
  CSV_INCONSISTENT_COLUMNS_ERROR_CODE,
  CSV_MAX_RECORDS_ERROR_CODE,
  CSV_PARSE_ERROR_CODE,
  MAX_CSV_VALUES,
  type TFeedbackCSVData,
  validateCsvRows,
} from "@/modules/ee/unify-feedback/sources/types";
import type { TImportResult } from "./import";

export type TCsvImportErrorCode =
  | typeof CSV_AT_LEAST_ONE_ROW_ERROR_CODE
  | typeof CSV_EMPTY_COLUMN_HEADERS_ERROR_CODE
  | typeof CSV_FILE_TOO_LARGE_ERROR_CODE
  | typeof CSV_FILES_ONLY_ERROR_CODE
  | typeof CSV_INCONSISTENT_COLUMNS_ERROR_CODE
  | typeof CSV_MAX_RECORDS_ERROR_CODE
  | typeof CSV_PARSE_ERROR_CODE;

export class CsvImportValidationError extends Error {
  readonly code: TCsvImportErrorCode;
  readonly row?: number;
  readonly max?: number;

  constructor(code: TCsvImportErrorCode, options: { row?: number; max?: number } = {}) {
    super(code);
    this.name = "CsvImportValidationError";
    this.code = code;
    this.row = options.row;
    this.max = options.max;
  }
}

const isCsvFile = (file: File): boolean => {
  const hasCsvExtension = file.name.toLowerCase().endsWith(".csv");
  const hasCsvMimeType = file.type === "" || file.type === "text/csv" || file.type.includes("csv");

  return hasCsvExtension && hasCsvMimeType;
};

const assertValidCsvFile = (file: File): void => {
  if (!isCsvFile(file)) {
    throw new CsvImportValidationError(CSV_FILES_ONLY_ERROR_CODE);
  }

  if (file.size > MAX_CSV_VALUES.FILE_SIZE) {
    throw new CsvImportValidationError(CSV_FILE_TOO_LARGE_ERROR_CODE);
  }
};

export const parseCsvImportFile = async (file: File): Promise<TFeedbackCSVData> => {
  assertValidCsvFile(file);
  const { parseFeedbackCsv } = await import("@/modules/ee/unify-feedback/sources/parse-feedback-csv");

  let data: TFeedbackCSVData;
  try {
    data = parseFeedbackCsv(await file.text());
  } catch {
    throw new CsvImportValidationError(CSV_PARSE_ERROR_CODE);
  }

  const issue = validateCsvRows(data);
  if (issue) {
    const { code, ...options } = issue;
    throw new CsvImportValidationError(code, options);
  }

  return data;
};

export const importCsvFile = async ({
  feedbackSourceId,
  workspaceId,
  file,
}: {
  feedbackSourceId: string;
  workspaceId: string;
  file: File;
}): Promise<TImportResult> => {
  const csvData = await parseCsvImportFile(file);
  const [{ importCsvData }, { getFeedbackSourceWithMappingsById, updateFeedbackSource }] = await Promise.all([
    import("./csv-import"),
    import("./service"),
  ]);
  const feedbackSource = await getFeedbackSourceWithMappingsById(feedbackSourceId, workspaceId);

  if (!feedbackSource) {
    throw new ResourceNotFoundError("FeedbackSource", feedbackSourceId);
  }

  const result = await importCsvData(feedbackSource, csvData);

  if (result.successes > 0) {
    await updateFeedbackSource(feedbackSourceId, workspaceId, {
      lastSyncAt: new Date(),
    });
  }

  return result;
};
