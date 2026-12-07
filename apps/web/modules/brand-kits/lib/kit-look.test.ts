import { describe, expect, test } from "vitest";
import { isBrandKitLocked } from "./kit-look";

describe("isBrandKitLocked", () => {
  test("a kit is locked unless it allows survey-level styling", () => {
    expect(isBrandKitLocked({ allowStyleOverwrite: true })).toBe(false);
    expect(isBrandKitLocked({ allowStyleOverwrite: false })).toBe(true);
  });
});
