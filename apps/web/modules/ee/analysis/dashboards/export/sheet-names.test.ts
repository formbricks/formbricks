import { describe, expect, test } from "vitest";
import { toSheetNames } from "./sheet-names";

const names = (...input: string[]) => toSheetNames(input, "Chart");

describe("toSheetNames", () => {
  test("drops what Excel refuses in a name", () => {
    expect(names("NPS: Q4/Q3 [all]*?", "'quoted'", "History", "a\nb")).toEqual([
      "NPS Q4 Q3 all",
      "quoted",
      "History 1",
      "a b",
    ]);
  });

  test("leaves no apostrophe at an edge, behind a space either", () => {
    expect(names("NPS' '", "' 'CSAT", "' '")).toEqual(["NPS", "CSAT", "Chart"]);
  });

  test("names a chart without a readable name", () => {
    expect(names("///", "", "???")).toEqual(["Chart", "Chart (2)", "Chart (3)"]);
  });

  test("takes a name once, whatever its case", () => {
    expect(names("NPS", "nps", "NPS (2)", "NPS")).toEqual(["NPS", "nps (2)", "NPS (2) (2)", "NPS (3)"]);
  });

  test("stays within 31 characters, the number included, and splits no emoji", () => {
    expect(names("x".repeat(31), "x".repeat(32))).toEqual(["x".repeat(31), `${"x".repeat(30)}…`]);
    expect(names(`${"x".repeat(29)}😀😀`)).toEqual([`${"x".repeat(29)}…`]);
  });

  test("cuts a long name after a whole word", () => {
    const long = "Key drivers, default minimum (30)";
    expect(names(long, long)).toEqual(["Key drivers, default minimum…", "Key drivers, default… (2)"]);
    expect(names("Pilot NPS vs last year (no earlier data)")).toEqual(["Pilot NPS vs last year (no…"]);
    expect(names("Comments, by the month and team – all")).toEqual(["Comments, by the month and…"]);
  });
});
