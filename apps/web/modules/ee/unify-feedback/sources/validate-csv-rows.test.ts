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
      validateCsvRows([
        { submission_id: "sub-1", field_id: "q1" },
        { field_id: "q2", submission_id: "sub-2" },
      ])
    ).toBeNull();
  });

  test("rejects zero rows", () => {
    expect(validateCsvRows([])).toEqual({ code: CSV_AT_LEAST_ONE_ROW_ERROR_CODE });
  });

  test("accepts exactly the record cap and rejects one more", () => {
    const rows = Array.from({ length: MAX_CSV_VALUES.RECORDS }, () => ({ a: "1" }));
    expect(validateCsvRows(rows)).toBeNull();

    expect(validateCsvRows([...rows, { a: "1" }])).toEqual({
      code: CSV_MAX_RECORDS_ERROR_CODE,
      max: MAX_CSV_VALUES.RECORDS,
    });
  });

  test("rejects a blank or whitespace-only header", () => {
    expect(validateCsvRows([{ a: "1", "": "2" }])).toEqual({ code: CSV_EMPTY_COLUMN_HEADERS_ERROR_CODE });
    expect(validateCsvRows([{ a: "1", "  ": "2" }])).toEqual({ code: CSV_EMPTY_COLUMN_HEADERS_ERROR_CODE });
  });

  test("names the first data row whose columns differ from the first row", () => {
    expect(validateCsvRows([{ a: "1", b: "2" }, { a: "3", b: "4" }, { a: "5" }])).toEqual({
      code: CSV_INCONSISTENT_COLUMNS_ERROR_CODE,
      row: 3,
    });
  });

  test("reports an empty header before inconsistent columns", () => {
    expect(validateCsvRows([{ a: "1", "": "2" }, { a: "3" }])).toEqual({
      code: CSV_EMPTY_COLUMN_HEADERS_ERROR_CODE,
    });
  });

  test("does not reorder the caller's rows", () => {
    const rows = [{ b: "1", a: "2" }];
    validateCsvRows(rows);
    expect(Object.keys(rows[0])).toEqual(["b", "a"]);
  });
});
