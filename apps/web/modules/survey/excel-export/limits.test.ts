import { describe, expect, test } from "vitest";
import { EXCEL_EXPORT_REPORTED_HEADER_MAX_CHARS, toReportedHeader } from "./limits";

describe("toReportedHeader", () => {
  test("keeps a header that fits", () => {
    const header = "a".repeat(EXCEL_EXPORT_REPORTED_HEADER_MAX_CHARS);
    expect(toReportedHeader(header)).toBe(header);
  });

  test("cuts a longer one to the limit, ending in an ellipsis, never mid-character", () => {
    const cut = toReportedHeader("😀".repeat(EXCEL_EXPORT_REPORTED_HEADER_MAX_CHARS + 1));
    expect(Array.from(cut)).toHaveLength(EXCEL_EXPORT_REPORTED_HEADER_MAX_CHARS);
    expect(cut).toBe(`${"😀".repeat(EXCEL_EXPORT_REPORTED_HEADER_MAX_CHARS - 1)}…`);
  });
});
