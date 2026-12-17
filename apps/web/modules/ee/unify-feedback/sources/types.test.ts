import { describe, expect, test } from "vitest";
import { parseFeedbackCsv } from "@/lib/feedback-source/parse-feedback-csv";
import { CSV_INCONSISTENT_COLUMNS_ERROR_CODE, validateCsvRows } from "./types";

describe("feedback CSV headers", () => {
  test.each([
    ["short first row followed by full rows", "s1\ns2,full\ns3,full"],
    ["single short row", "s1"],
  ])("reports row 1 for a %s", (_label, data) => {
    const { headers, rows } = parseFeedbackCsv(`submission_id,value\n${data}`);

    expect(validateCsvRows(rows, headers)).toEqual({ code: CSV_INCONSISTENT_COLUMNS_ERROR_CODE, row: 1 });
  });
});
