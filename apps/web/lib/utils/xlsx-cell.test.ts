import { describe, expect, test } from "vitest";
import { XLSX_MAX_CELL_LENGTH, XLSX_TRUNCATION_MARKER, truncateForXlsxCell } from "./xlsx-cell";

describe("truncateForXlsxCell", () => {
  test("should not split a surrogate pair at the cut", () => {
    const keep = XLSX_MAX_CELL_LENGTH - XLSX_TRUNCATION_MARKER.length;
    // Place an emoji so its high surrogate is the last kept code unit.
    const value = "d".repeat(keep - 1) + "😀" + "e".repeat(100);
    const result = truncateForXlsxCell(value);
    expect(result).toBe("d".repeat(keep - 1) + XLSX_TRUNCATION_MARKER);
    expect(result.length).toBeLessThanOrEqual(XLSX_MAX_CELL_LENGTH);
  });

  test("should keep a surrogate pair that ends exactly at the cut", () => {
    const keep = XLSX_MAX_CELL_LENGTH - XLSX_TRUNCATION_MARKER.length;
    const value = "d".repeat(keep - 2) + "😀" + "e".repeat(100);
    expect(truncateForXlsxCell(value)).toBe("d".repeat(keep - 2) + "😀" + XLSX_TRUNCATION_MARKER);
  });

  test("should pass numbers and short strings through unchanged", () => {
    expect(truncateForXlsxCell(42)).toBe(42);
    expect(truncateForXlsxCell("short")).toBe("short");
    expect(truncateForXlsxCell(undefined)).toBeUndefined();
  });
});
