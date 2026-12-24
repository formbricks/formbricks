import { describe, expect, test } from "vitest";
import { isTypedLetter } from "./number-input";

describe("isTypedLetter", () => {
  test.each(["e", "E", "a", "é", "ж"])("is true for the typed letter %s", (data) => {
    expect(isTypedLetter({ inputType: "insertText", data })).toBe(true);
  });

  test.each(["0", "9", "-", "+", ".", ",", "٣"])("is false for %s, which a number may hold", (data) => {
    expect(isTypedLetter({ inputType: "insertText", data })).toBe(false);
  });

  test("is false for a deletion and for pasted text", () => {
    expect(isTypedLetter({ inputType: "deleteContentBackward", data: null })).toBe(false);
    expect(isTypedLetter({ inputType: "insertFromPaste", data: "12 seats" })).toBe(false);
  });
});
