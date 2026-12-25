import { describe, expect, test } from "vitest";
import { AA_CONTRAST_RATIO, ensureReadable, getContrastRatio, normalizeHex } from "./colors";

describe("normalizeHex", () => {
  test.each([
    ["#aabbcc", "#aabbcc"],
    ["#AABBCC", "#aabbcc"],
    ["aabbcc", "#aabbcc"],
    ["#abc", "#aabbcc"],
    ["#abcd", "#aabbcc"],
    ["#aabbccdd", "#aabbcc"],
  ])("normalizes %s to %s", (input, expected) => {
    expect(normalizeHex(input)).toBe(expected);
  });

  test.each([
    ["an empty string", ""],
    ["a five-digit hex", "#abcde"],
    ["a non-hex digit", "#gggggg"],
    ["an attribute injection", '#000" opacity="0'],
    ["a mangled query string", "#58d7a5&name=Survey"],
  ])("rejects %s", (_label, input) => {
    expect(normalizeHex(input)).toBeUndefined();
  });
});

describe("ensureReadable", () => {
  test("turns to the other pole on a mid-tone surface where the brightness pole can't reach the ratio", () => {
    // #00cc00 counts as dark by brightness, but white on it is ~2.2:1 and black ~9.6:1.
    const result = ensureReadable("#33aa33", "#00cc00");

    expect(getContrastRatio(result, "#00cc00")).toBeGreaterThanOrEqual(AA_CONTRAST_RATIO);
  });

  test("keeps a readable colour, and nudges toward the brightness pole where that pole reaches the ratio", () => {
    expect(ensureReadable("#33aa33", "#ffffff", 3)).toBe("#33aa33");
    expect(getContrastRatio(ensureReadable("#cccccc", "#ffffff"), "#ffffff")).toBeGreaterThanOrEqual(
      AA_CONTRAST_RATIO
    );
  });

  test("returns the higher-contrast pole when neither reaches the ratio", () => {
    expect(ensureReadable("#666666", "#666666", 21)).toBe("#ffffff");
    expect(ensureReadable("#00cc00", "#00cc00", 21)).toBe("#000000");
  });
});
