import { describe, expect, test } from "vitest";
import { formatStatsCount, formatStatsRate } from "./stats-format";

describe("formatStatsRate", () => {
  test.each([
    [37.5, "37.5%"],
    [0, "0%"],
    [100, "100%"],
    [33.33, "33.3%"],
  ])("shows %s as a percentage to one decimal", (rate, expected) => {
    expect(formatStatsRate(rate, "en-US")).toBe(expected);
  });

  test("shows a dash where there is no rate (no opens)", () => {
    expect(formatStatsRate(null, "en-US")).toBe("—");
  });
});

describe("formatStatsCount", () => {
  test("groups digits the viewer's way", () => {
    expect(formatStatsCount(12345, "de-DE")).toBe("12.345");
  });
});
