import { describe, expect, test } from "vitest";
import { isInVulnerableRange } from "./release-line-gate.mjs";

// An advisory bound that is not a full version must never read a vulnerable version as clean: that would
// close its Dependabot tickets with the line still exposed.
describe("isInVulnerableRange with a partial bound", () => {
  test("on <=, > or =, or with an x, is unknown, so the ticket holds", () => {
    expect(isInVulnerableRange("7.0.6", "<= 7")).toBeNull();
    expect(isInVulnerableRange("7.0.6", ">= 6.0.0, <= 7.x")).toBeNull();
    expect(isInVulnerableRange("7.0.6", "> 7")).toBeNull();
    expect(isInVulnerableRange("7.0.6", "= 7.0")).toBeNull();
    expect(isInVulnerableRange("7.0.6", "< 7.x")).toBeNull();
  });

  test("on < or >= is padded with zeros, which is exact for those two", () => {
    expect(isInVulnerableRange("7.0.6", "< 7.1")).toBe(true);
    expect(isInVulnerableRange("16.0.0", ">= 13.0, < 14.2.30")).toBe(false);
    expect(isInVulnerableRange("14.0.0", ">= 0, < 15.3.0")).toBe(true);
  });

  test("a full bound with a v prefix, prerelease or build metadata still parses", () => {
    expect(isInVulnerableRange("7.0.6", "< v7.1.0")).toBe(true);
    expect(isInVulnerableRange("7.0.6", "< 7.1.0-rc.1")).toBe(true);
    expect(isInVulnerableRange("7.0.6", "< 7.0.6+build.5")).toBe(false);
  });
});
