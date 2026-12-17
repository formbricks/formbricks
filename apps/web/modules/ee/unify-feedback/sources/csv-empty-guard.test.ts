import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import { parseFeedbackCsv } from "@/lib/feedback-source/parse-feedback-csv";
import { createFeedbackCSVDataSchema } from "./types";

// ENG-1799: a header-only CSV (zero data rows) must surface the friendly CSV_AT_LEAST_ONE_ROW error,
// NOT crash with a raw "Cannot convert undefined to object". The crash was a `.superRefine` that
// dereferenced `Object.keys(rows[0])` even after `.min(1)` had failed. The schema now delegates to
// `validateCsvRows`, which checks for zero rows first (ENG-1803). This drives the real schema + csv-parse
// through the exact parse+validate chain both consumers use (csv-feedback-source-ui.tsx,
// csv-import-modal.tsx) to prove empty input fails validation cleanly.

const t = ((key: string) => key) as unknown as TFunction;

describe("createFeedbackCSVDataSchema — header-only CSV guard (ENG-1799)", () => {
  test.each([
    ["header + trailing newline", "submission_id,field_id,field_type,response_value\n"],
    ["header, no trailing newline", "submission_id,field_id,field_type,response_value"],
    ["header + blank lines", "submission_id,field_id,field_type,response_value\n\n\n"],
  ])("%s → zero rows, validation fails cleanly instead of throwing", (_label, csv) => {
    const data = parseFeedbackCsv(csv);

    // The precondition that made the refinement throw: rows[0] is undefined.
    expect(data.rows).toHaveLength(0);
    expect(data.rows[0]).toBeUndefined();

    // safeParse must resolve to a failure (not throw) with the friendly message.
    const result = createFeedbackCSVDataSchema(t).safeParse(data);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe("workspace.unify.csv_at_least_one_row");
    }
  });

  test("a valid single-row CSV still passes (guard does not over-reject)", () => {
    const data = parseFeedbackCsv("submission_id,field_id,field_type,response_value\nsub-1,q1,text,hi");
    expect(data.rows).toHaveLength(1);
    expect(createFeedbackCSVDataSchema(t).safeParse(data).success).toBe(true);
  });
});
