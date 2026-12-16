import { describe, expect, test } from "vitest";
import { getCodeTypedBeforeHydration } from "./typed-before-hydration";

describe("getCodeTypedBeforeHydration", () => {
  test("reads a code typed into the first box", () => {
    expect(getCodeTypedBeforeHydration(["9999", "", "", ""], 4)).toBe("9999");
  });

  test("reads the boxes in order and keeps only digits, up to the code's length", () => {
    expect(getCodeTypedBeforeHydration(["1a", " 2", "345", ""], 4)).toBe("1234");
  });

  test("is null when nothing was typed", () => {
    expect(getCodeTypedBeforeHydration(["", "", "", ""], 4)).toBeNull();
    expect(getCodeTypedBeforeHydration(["x", "", "", ""], 4)).toBeNull();
  });
});
