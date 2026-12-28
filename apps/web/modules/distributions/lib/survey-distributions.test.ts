import { describe, expect, test } from "vitest";
import { hasDistributions } from "./survey-distributions";

describe("hasDistributions", () => {
  test("a link survey has distributions; an app survey has none", () => {
    expect(hasDistributions({ type: "link" })).toBe(true);
    expect(hasDistributions({ type: "app" })).toBe(false);
  });
});
