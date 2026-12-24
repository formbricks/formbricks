import { describe, expect, test } from "vitest";
import { getUnifySectionHref } from "./unify-hrefs";

describe("getUnifySectionHref", () => {
  test("builds a Unify section's address under the workspace", () => {
    expect(getUnifySectionHref("ws1", "taxonomy")).toBe("/workspaces/ws1/unify/taxonomy");
    expect(getUnifySectionHref("ws1", "sources")).toBe("/workspaces/ws1/unify/sources");
  });
});
