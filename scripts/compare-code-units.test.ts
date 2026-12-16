import { describe, expect, test } from "vitest";
import { compareCodeUnits } from "./compare-code-units.mjs";

describe("compareCodeUnits", () => {
  test("orders like the default sort, upper case before lower case", () => {
    const names = ["b", "a", "B", "ä", "A", "a"];
    expect([...names].sort(compareCodeUnits)).toEqual(["A", "B", "a", "a", "b", "ä"]);
  });
});
