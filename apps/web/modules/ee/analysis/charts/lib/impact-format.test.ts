import { describe, expect, test } from "vitest";
import { formatImpact } from "./impact-format";

describe("formatImpact", () => {
  test.each([
    [-7.26, "−7.3"],
    [4.21, "+4.2"],
    [-0.04, "0.0"],
    [0, "0.0"],
  ])("prints %s as %s", (impact, text) => {
    expect(formatImpact(impact, "en-US")).toBe(text);
  });

  test("uses the locale's decimal sign", () => {
    expect(formatImpact(13.07, "de-DE")).toBe("+13,1");
  });
});
