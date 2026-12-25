import { describe, expect, test } from "vitest";
import { formatStatsRange, listStatsDays, resolveStatsRangeSelection } from "./stats-range";

describe("formatStatsRange", () => {
  test("names the first and last UTC day of the range", () => {
    expect(formatStatsRange({ from: "2026-09-17", to: "2026-10-16" }, "en-US")).toBe("Sep 17 – Oct 16");
  });

  test("names a one-day range once", () => {
    expect(formatStatsRange({ from: "2026-10-16", to: "2026-10-16" }, "en-US")).toBe("Oct 16");
  });
});

describe("listStatsDays", () => {
  test("lists every day of the range, across a month's end", () => {
    expect(listStatsDays({ from: "2026-11-29", to: "2026-12-01" })).toEqual([
      "2026-11-29",
      "2026-11-30",
      "2026-12-01",
    ]);
  });
});

describe("resolveStatsRangeSelection", () => {
  test("cuts a preset in UTC days, late in the UTC day too", () => {
    expect(resolveStatsRangeSelection({ preset: "last 7 days" }, new Date("2026-10-16T23:30:00Z"))).toEqual({
      from: "2026-10-10",
      to: "2026-10-16",
    });
  });
});
