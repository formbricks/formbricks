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
    expect(names("NPS' '", "' 'CSAT", `${"x".repeat(29)} 'y`, "' '")).toEqual([
      "NPS",
      "CSAT",
      "x".repeat(29),
      "Chart",
    ]);
  });

  test("names a chart without a readable name", () => {
    expect(names("///", "", "???")).toEqual(["Chart", "Chart (2)", "Chart (3)"]);
  });

  test("takes a name once, whatever its case", () => {
    expect(names("NPS", "nps", "NPS (2)", "NPS")).toEqual(["NPS", "nps (2)", "NPS (2) (2)", "NPS (3)"]);
  });

  test("stays within 31 characters, the number included, and splits no emoji", () => {
    const long = "Response table with every comment";
    expect(names("x".repeat(31), "x".repeat(32))).toEqual(["x".repeat(31), `${"x".repeat(27)} (2)`]);
    expect(names(long, long).every((name) => name.length <= 31)).toBe(true);
    expect(names(`${"x".repeat(30)}😀`)).toEqual(["x".repeat(30)]);
  });
});
