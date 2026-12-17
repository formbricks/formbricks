import { describe, expect, test } from "vitest";
import { getTabbableIndex } from "./tabbable-index";

describe("getTabbableIndex", () => {
  test.each([
    [["", "", "", "", "", ""], 0],
    [["1", "2", "", "", "", ""], 2],
    [["1", "", "3", "", "", ""], 1],
    [["1", "2", "3", "4", "5", "6"], 5],
  ])("in %j only box %i is reached with Tab", (items, index) => {
    expect(getTabbableIndex(items)).toBe(index);
  });
});
