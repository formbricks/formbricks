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
  test("returns null for rows that share one set of named columns", () => {
    expect(
      validateCsvRows(
        [
          { submission_id: "sub-1", field_id: "q1" },
          { field_id: "q2", submission_id: "sub-2" },
        ],
        ["submission_id", "field_id"]
      )
    ).toBeNull();
  });

  test("rejects zero rows", () => {
    expect(validateCsvRows([], ["a"])).toEqual({ code: CSV_AT_LEAST_ONE_ROW_ERROR_CODE });
  });

  test("accepts exactly the record cap and rejects one more", () => {
    const rows = Array.from({ length: MAX_CSV_VALUES.RECORDS }, () => ({ a: "1" }));
    expect(validateCsvRows(rows, ["a"])).toBeNull();

    expect(validateCsvRows([...rows, { a: "1" }], ["a"])).toEqual({
      code: CSV_MAX_RECORDS_ERROR_CODE,
      max: MAX_CSV_VALUES.RECORDS,
    });
  });

  test("rejects a blank or whitespace-only header", () => {
    expect(validateCsvRows([{ a: "1", "": "2" }], ["a", ""])).toEqual({
      code: CSV_EMPTY_COLUMN_HEADERS_ERROR_CODE,
    });
    expect(validateCsvRows([{ a: "1", "  ": "2" }], ["a", "  "])).toEqual({
      code: CSV_EMPTY_COLUMN_HEADERS_ERROR_CODE,
    });
  });

  test("names the first data row whose columns differ from the header", () => {
    expect(validateCsvRows([{ a: "1", b: "2" }, { a: "3", b: "4" }, { a: "5" }], ["a", "b"])).toEqual({
      code: CSV_INCONSISTENT_COLUMNS_ERROR_CODE,
      row: 3,
    });
  });

  test("reports an empty header before inconsistent columns", () => {
    expect(validateCsvRows([{ a: "1", "": "2" }, { a: "3" }], ["a", ""])).toEqual({
      code: CSV_EMPTY_COLUMN_HEADERS_ERROR_CODE,
    });
  });
});
