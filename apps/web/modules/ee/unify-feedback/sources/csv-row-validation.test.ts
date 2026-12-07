import { describe, expect, test } from "vitest";
import {
  CSV_AT_LEAST_ONE_ROW_ERROR_CODE,
  CSV_EMPTY_COLUMN_HEADERS_ERROR_CODE,
  CSV_INCONSISTENT_COLUMNS_ERROR_CODE,
  CSV_MAX_RECORDS_ERROR_CODE,
  MAX_CSV_VALUES,
  validateCsvRows,
} from "./types";

describe("validateCsvRows", () => {
  test("passes rows that share one set of named columns, in any key order", () => {
    expect(
      validateCsvRows([
        { submission_id: "sub-1", field_id: "q1" },
        { field_id: "q2", submission_id: "sub-2" },
      ])
    ).toBeNull();
  });

  test("rejects no rows", () => {
    expect(validateCsvRows([])).toEqual({ code: CSV_AT_LEAST_ONE_ROW_ERROR_CODE });
  });

  test("rejects more rows than the limit, and accepts exactly the limit", () => {
    const rows = Array.from({ length: MAX_CSV_VALUES.RECORDS }, (_, i) => ({ id: String(i) }));

    expect(validateCsvRows(rows)).toBeNull();
    expect(validateCsvRows([...rows, { id: "one-too-many" }])).toEqual({
      code: CSV_MAX_RECORDS_ERROR_CODE,
      max: MAX_CSV_VALUES.RECORDS,
    });
  });

  test("rejects a blank column header", () => {
    expect(validateCsvRows([{ submission_id: "sub-1", "  ": "q1" }])).toEqual({
      code: CSV_EMPTY_COLUMN_HEADERS_ERROR_CODE,
    });
  });

  test("names the first row whose columns differ from the first row's", () => {
    expect(
      validateCsvRows([
        { submission_id: "sub-1", field_id: "q1" },
        { submission_id: "sub-2", field_id: "q2" },
        { submission_id: "sub-3" },
        { other: "x" },
      ])
    ).toEqual({ code: CSV_INCONSISTENT_COLUMNS_ERROR_CODE, row: 3 });
  });

  test("reports a blank header before a short row when both are present", () => {
    expect(validateCsvRows([{ submission_id: "sub-1", "": "q1" }, { submission_id: "sub-2" }])).toEqual({
      code: CSV_EMPTY_COLUMN_HEADERS_ERROR_CODE,
    });
  });
});
