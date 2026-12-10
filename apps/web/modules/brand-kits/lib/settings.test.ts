import { describe, expect, test } from "vitest";
import { getAvailabilityChange, needsOrganizationDefault } from "./settings";

describe("getAvailabilityChange", () => {
  test("sends nothing while the draft matches the saved availability", () => {
    expect(
      getAvailabilityChange({ availability: "all", availableWorkspaceIds: [] }, { type: "all" })
    ).toBeNull();
    expect(
      getAvailabilityChange(
        { availability: "workspaces", availableWorkspaceIds: ["b", "a"] },
        { type: "workspaces", workspaceIds: ["a", "b"] }
      )
    ).toBeNull();
  });

  test("sends the draft when it differs", () => {
    expect(
      getAvailabilityChange(
        { availability: "all", availableWorkspaceIds: [] },
        {
          type: "workspaces",
          workspaceIds: ["a"],
        }
      )
    ).toEqual({ type: "workspaces", workspaceIds: ["a"] });
    expect(
      getAvailabilityChange({ availability: "workspaces", availableWorkspaceIds: ["a"] }, { type: "all" })
    ).toEqual({ type: "all" });
  });
});

describe("needsOrganizationDefault", () => {
  test("asks for an Organization default kit only while kits exist and none is the default", () => {
    expect(needsOrganizationDefault([])).toBe(false);
    expect(needsOrganizationDefault([{ isOrganizationDefault: false }])).toBe(true);
    expect(
      needsOrganizationDefault([{ isOrganizationDefault: false }, { isOrganizationDefault: true }])
    ).toBe(false);
  });
});
