import { describe, expect, test } from "vitest";
import { findRootWithCompression } from "./parent-map";

describe("findRootWithCompression", () => {
  test("returns the self-linked root and points every visited node at it", () => {
    const links = new Map([
      ["a", "b"],
      ["b", "c"],
      ["c", "c"],
    ]);

    expect(findRootWithCompression(links, "a", (node) => links.get(node) === node)).toBe("c");
    expect(links.get("a")).toBe("c");
    expect(links.get("b")).toBe("c");
  });

  test("walks links that end at the first missing key and compresses the path", () => {
    const links = new Map([
      [1, 2],
      [2, 3],
    ]);

    expect(findRootWithCompression(links, 1, (node) => !links.has(node))).toBe(3);
    expect(links.get(1)).toBe(3);
    expect(links.get(2)).toBe(3);
  });
});
