import { describe, expect, test } from "vitest";
import { parseFeedbackCsv } from "@/lib/feedback-source/parse-feedback-csv";
import { CSV_INCONSISTENT_COLUMNS_ERROR_CODE, validateCsvRows } from "./types";

describe("feedback CSV headers", () => {
  test("keeps one mapping per column name in header order when names repeat", () => {
    const { headers, rows } = parseFeedbackCsv("value,2,value\nfirst,second,last");

    expect(headers).toEqual(["value", "2"]);
    expect(rows).toEqual([{ value: "last", "2": "second" }]);
    expect(validateCsvRows(rows, headers)).toBeNull();
  });

  test("reports a missing final cell even when its name appeared earlier", () => {
    const { headers, rows } = parseFeedbackCsv("submission_id,value,value\ns1,first");

    expect(validateCsvRows(rows, headers)).toEqual({ code: CSV_INCONSISTENT_COLUMNS_ERROR_CODE, row: 1 });
  });

  test.each([
    ["short first row followed by full rows", "s1\ns2,full\ns3,full"],
    ["single short row", "s1"],
  ])("reports row 1 for a %s", (_label, data) => {
    const { headers, rows } = parseFeedbackCsv(`submission_id,value\n${data}`);

    expect(validateCsvRows(rows, headers)).toEqual({ code: CSV_INCONSISTENT_COLUMNS_ERROR_CODE, row: 1 });
  });
});
