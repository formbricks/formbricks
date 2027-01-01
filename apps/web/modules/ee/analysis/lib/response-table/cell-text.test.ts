import { describe, expect, test } from "vitest";
import { getResponseTableCellText } from "./cell-text";

const context = { t: ((key: string) => key) as never, locale: "en-US", timeZone: "America/New_York" };

describe("getResponseTableCellText", () => {
  test("shows an instant in the reporting time zone", () => {
    const text = getResponseTableCellText({ type: "time" }, "2026-12-01T02:30:00.000Z", context);
    expect(text.replaceAll("\u202F", " ")).toBe("Nov 30, 2026, 9:30 PM");
  });

  test("shows an answered date as the day given, whatever the time zone", () => {
    expect(getResponseTableCellText({ type: "date" }, "2026-12-01", context)).toContain("1");
    expect(getResponseTableCellText({ type: "date" }, "2026-12-01", context)).not.toContain("30");
  });

  test("translates each sentiment of a response", () => {
    const text = getResponseTableCellText(
      { type: "text", field: "FeedbackRecords.sentiment" },
      "very_positive, negative",
      context
    );
    expect(text).toBe(
      "workspace.analysis.charts.sentiment_value_very_positive, workspace.analysis.charts.sentiment_value_negative"
    );
  });

  test("leaves answers as they were given, a formula and two joined scores included", () => {
    expect(getResponseTableCellText({ type: "text" }, "=SUM(A1:A9)", context)).toBe("=SUM(A1:A9)");
    expect(getResponseTableCellText({ type: "number" }, "8, 3", context)).toBe("8, 3");
    expect(getResponseTableCellText({ type: "number" }, 0, context)).toBe("0");
  });

  test("is empty for a response without a value", () => {
    expect(getResponseTableCellText({ type: "text" }, null, context)).toBe("");
  });
});
