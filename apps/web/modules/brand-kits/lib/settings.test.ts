import { describe, expect, test } from "vitest";
import {
  getAvailabilityChange,
  getDefaultSwitch,
  getVisibleWorkspaceRows,
  needsOrganizationDefault,
} from "./settings";

const KIT_ID = "clkit11111111111111111111";
const row = (id: string, overrides: Partial<Parameters<typeof getDefaultSwitch>[0]> = {}) => ({
  id,
  name: id,
  isAvailable: true,
  defaultBrandKit: { id: "clother", name: "Electrolux" },
  surveyCount: 0,
  ...overrides,
});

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

describe("getVisibleWorkspaceRows", () => {
  test("lists every workspace for all workspaces, else the selected ones in the rows' order", () => {
    const rows = [row("a"), row("b"), row("c")];
    expect(getVisibleWorkspaceRows(rows, { type: "all" }).map(({ id }) => id)).toEqual(["a", "b", "c"]);
    expect(
      getVisibleWorkspaceRows(rows, { type: "workspaces", workspaceIds: ["c", "a"] }).map(({ id }) => id)
    ).toEqual(["a", "c"]);
  });
});

describe("getDefaultSwitch", () => {
  test("is on and can't be turned off where the kit is the default: every workspace needs one", () => {
    expect(getDefaultSwitch(row("a", { defaultBrandKit: { id: KIT_ID, name: "AEG" } }), KIT_ID)).toEqual({
      checked: true,
      disabledReason: "is_default",
    });
  });

  test("is off and can be turned on where the kit is available as saved", () => {
    expect(getDefaultSwitch(row("a"), KIT_ID)).toEqual({ checked: false, disabledReason: null });
  });

  test("waits for the save where the kit is not available yet", () => {
    expect(getDefaultSwitch(row("a", { isAvailable: false }), KIT_ID)).toEqual({
      checked: false,
      disabledReason: "not_saved",
    });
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
