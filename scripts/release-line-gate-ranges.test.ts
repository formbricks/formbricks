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

  test("a version outside the partial bound compares the same in either reading", () => {
    expect(isInVulnerableRange("8.0.0", "<= 7")).toBe(false);
    expect(isInVulnerableRange("8.0.0", "<= v7")).toBe(false);
    expect(isInVulnerableRange("6.9.9", "<= 7")).toBe(true);
    expect(isInVulnerableRange("6.9.9", "> 7")).toBe(false);
    expect(isInVulnerableRange("7.1.0", "= 7.0")).toBe(false);
  });

  test("a bound the version fails puts it outside, whatever an unknown bound beside it means", () => {
    expect(isInVulnerableRange("6.0.0", "> 6, <= 5.10.9")).toBe(false);
    expect(isInVulnerableRange("6.0.0", "<= 5.10.9, > 6")).toBe(false);
    expect(isInVulnerableRange("6.0.0", "> 0, <= 5.10.9")).toBe(false);
    expect(isInVulnerableRange("5.10.0", "> 0, <= 5.10.9")).toBe(true);
    expect(isInVulnerableRange("6.0.0", "> 6, <= 6.5.0")).toBeNull();
    // Text that is no bound at all: nothing in the range is trusted.
    expect(isInVulnerableRange("8.0.0", "< 5.0.0 || > 6.0.0, < 7.0.0")).toBeNull();
    expect(isInVulnerableRange("9.0.0", ">5.0.0||>8.0.0, <7.0.0")).toBeNull();
    expect(isInVulnerableRange("9.0.0", "<7.0.0, >5.0.0||>8.0.0")).toBeNull();
    expect(isInVulnerableRange("8.0.0", ">= 7.x, < 7.5.0")).toBeNull();
  });

  test("on < or >= is padded with zeros, and a prerelease sorts below it", () => {
    expect(isInVulnerableRange("7.0.6", "< 7.1")).toBe(true);
    expect(isInVulnerableRange("16.0.0", ">= 13.0, < 14.2.30")).toBe(false);
    expect(isInVulnerableRange("14.0.0", ">= 0, < 15.3.0")).toBe(true);
    expect(isInVulnerableRange("7.1.0-rc.1", "< 7.1")).toBe(true);
    expect(isInVulnerableRange("7.1.0-rc.1", ">= 7.1")).toBe(false);
  });

  test("a full bound with a v prefix, prerelease or build metadata still parses", () => {
    expect(isInVulnerableRange("7.0.6", "< v7.1.0")).toBe(true);
    expect(isInVulnerableRange("7.0.6", "< 7.1.0-rc.1")).toBe(true);
    expect(isInVulnerableRange("7.0.6", "< 7.0.6+build.5")).toBe(false);
  });
});
