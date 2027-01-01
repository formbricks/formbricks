import { describe, expect, test } from "vitest";
import { resolveComparisonPeriods, toEarlierPeriodQuery } from "./comparison-period";

const at = (now: string, timeZone = "UTC") => ({ timeZone, now: new Date(now) });
const CHRISTMAS = at("2026-12-25T12:00:00Z");

const days = (
  range: string | [string, string],
  compareWith: "previousPeriod" | "samePeriodLastYear",
  clock = CHRISTMAS
) => {
  const periods = resolveComparisonPeriods(range, compareWith, clock);
  return periods && [periods.current, periods.earlier].map(({ from, to }) => `${from} – ${to}`);
};

describe("previous period", () => {
  test.each([
    ["this month", ["2026-12-01 – 2026-12-25", "2026-11-01 – 2026-11-25"]],
    ["last month", ["2026-11-01 – 2026-11-30", "2026-10-01 – 2026-10-31"]],
    ["this quarter", ["2026-10-01 – 2026-12-25", "2026-07-01 – 2026-09-25"]],
    ["last quarter", ["2026-07-01 – 2026-09-30", "2026-04-01 – 2026-06-30"]],
    ["this year", ["2026-01-01 – 2026-12-25", "2025-01-01 – 2025-12-25"]],
    ["last year", ["2025-01-01 – 2025-12-31", "2024-01-01 – 2024-12-31"]],
  ])("compares the calendar range %s by the calendar", (preset, expected) => {
    expect(days(preset, "previousPeriod")).toEqual(expected);
  });

  test.each([
    ["today", ["2026-12-25 – 2026-12-25", "2026-12-24 – 2026-12-24"]],
    ["yesterday", ["2026-12-24 – 2026-12-24", "2026-12-23 – 2026-12-23"]],
    ["last 7 days", ["2026-12-19 – 2026-12-25", "2026-12-12 – 2026-12-18"]],
    ["last 30 days", ["2026-11-26 – 2026-12-25", "2026-10-27 – 2026-11-25"]],
  ])("compares the rolling range %s with the same length right before", (preset, expected) => {
    expect(days(preset, "previousPeriod")).toEqual(expected);
  });

  test("compares a custom range with the same length right before", () => {
    expect(days(["2026-12-10", "2026-12-14"], "previousPeriod")).toEqual([
      "2026-12-10 – 2026-12-14",
      "2026-12-05 – 2026-12-09",
    ]);
  });

  test("compares a custom range across a clock change by whole days", () => {
    expect(days(["2026-10-20", "2026-11-02"], "previousPeriod")?.[1]).toBe("2026-10-06 – 2026-10-19");
  });

  test("ends on the earlier month's last day when it is shorter", () => {
    expect(days("this month", "previousPeriod", at("2026-03-31T12:00:00Z"))?.[1]).toBe(
      "2026-02-01 – 2026-02-28"
    );
    expect(days("this month", "previousPeriod", at("2028-03-30T12:00:00Z"))?.[1]).toBe(
      "2028-02-01 – 2028-02-29"
    );
    expect(days("last month", "previousPeriod", at("2028-04-02T12:00:00Z"))?.[1]).toBe(
      "2028-02-01 – 2028-02-29"
    );
  });

  test("moves the last 24 hours by instants, without overlapping them", () => {
    expect(resolveComparisonPeriods("last 24 hours", "previousPeriod", CHRISTMAS)?.earlier).toEqual({
      from: "2026-12-23T12:00:00.000Z",
      to: "2026-12-24T11:59:59.999Z",
    });
  });
});

describe("same period last year", () => {
  test.each([
    ["this month", "2025-12-01 – 2025-12-25"],
    ["last 7 days", "2025-12-19 – 2025-12-25"],
    ["last year", "2024-01-01 – 2024-12-31"],
  ])("takes the same dates one year earlier for %s", (preset, earlier) => {
    expect(days(preset, "samePeriodLastYear")?.[1]).toBe(earlier);
  });

  test("compares a whole February with the whole one of a leap year", () => {
    expect(days("last month", "samePeriodLastYear", at("2029-03-10T12:00:00Z"))).toEqual([
      "2029-02-01 – 2029-02-28",
      "2028-02-01 – 2028-02-29",
    ]);
  });

  test("reads 29 February as 28 February in a year without one", () => {
    expect(days(["2028-02-29", "2028-02-29"], "samePeriodLastYear")?.[1]).toBe("2027-02-28 – 2027-02-28");
  });
});

test("cuts days in the organization's time zone", () => {
  // Already 1 January in Auckland, still 31 December in Los Angeles.
  const now = "2026-12-31T20:00:00Z";
  expect(days("this month", "previousPeriod", at(now, "Pacific/Auckland"))).toEqual([
    "2027-01-01 – 2027-01-01",
    "2026-12-01 – 2026-12-01",
  ]);
  expect(days("this month", "previousPeriod", at(now, "America/Los_Angeles"))).toEqual([
    "2026-12-01 – 2026-12-31",
    "2026-11-01 – 2026-11-30",
  ]);
});

test("has no dates to move for a relative range only Cube reads", () => {
  expect(days("last 3 months", "previousPeriod")).toBeNull();
});

describe("toEarlierPeriodQuery", () => {
  const query = {
    measures: ["FeedbackRecords.npsScore"],
    filters: [{ member: "FeedbackRecords.sentiment", operator: "equals" as const, values: ["positive"] }],
    timeDimensions: [{ dimension: "FeedbackRecords.collectedAt", dateRange: "this month" }],
  };

  test("moves the range and keeps the filters", () => {
    expect(toEarlierPeriodQuery(query, "previousPeriod", CHRISTMAS)?.query).toEqual({
      ...query,
      timeDimensions: [{ dimension: "FeedbackRecords.collectedAt", dateRange: ["2026-11-01", "2026-11-25"] }],
    });
  });

  test("is null for all time", () => {
    expect(toEarlierPeriodQuery({ ...query, timeDimensions: [] }, "previousPeriod", CHRISTMAS)).toBeNull();
  });
});
