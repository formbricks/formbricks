import { describe, expect, test } from "vitest";
import {
  getBrandKitSwatch,
  getBrandKitUses,
  getDeleteUsageFromRefusal,
  getDeleteUsageFromSummary,
  getInUseLines,
  getReplacementOptions,
  isBrandKitInUse,
} from "./display";

describe("getBrandKitSwatch", () => {
  test("draws a kit's card in its own light colors, the button in its brand color when it has no button color", () => {
    expect(
      getBrandKitSwatch({
        allowStyleOverwrite: true,
        brandColor: { light: "#ff0000" },
        cardBackgroundColor: { light: "#ffffff" },
        cardBorderColor: { light: "#000000" },
        elementHeadlineColor: { light: "#111111" },
        background: { bgType: "color", bg: "#eeeeee" },
        roundness: 4,
      })
    ).toEqual({
      pageColor: "#eeeeee",
      cardColor: "#ffffff",
      cardBorderColor: "#000000",
      headlineColor: "#111111",
      buttonColor: "#ff0000",
      roundness: 4,
    });
  });

  test("falls back to Formbricks' defaults for a kit with nothing set", () => {
    expect(getBrandKitSwatch({ allowStyleOverwrite: true })).toEqual({
      pageColor: "#f8fafc",
      cardColor: "#f8f9fd",
      cardBorderColor: "#d2d9ef",
      headlineColor: "#142a72",
      buttonColor: "#1e40af",
      roundness: 8,
    });
  });
});

describe("getInUseLines", () => {
  test("lists surveys and workflows with their workspace, then the workspaces it is the default of, and how many are not named", () => {
    expect(
      getInUseLines({
        surveys: [{ id: "s1", name: "NPS", workspaceId: "w1", workspaceName: "Germany" }],
        surveyCount: 3,
        workflows: [{ id: "f1", name: "Thank you", workspaceId: "w2", workspaceName: "Austria" }],
        workflowCount: 25,
        popups: [],
        popupCount: 0,
        workspaces: [{ id: "w1", name: "Germany" }],
        isOrganizationDefault: false,
      })
    ).toEqual({
      surveys: ["NPS (Germany)"],
      moreSurveys: 2,
      workflows: ["Thank you (Austria)"],
      moreWorkflows: 24,
      popups: [],
      morePopups: 0,
      workspaces: ["Germany"],
      isOrganizationDefault: false,
    });
  });
});

describe("delete usage", () => {
  test("reads the kit list's hint: survey and workflow counts, Workspace defaults by name, Organization default", () => {
    expect(
      getDeleteUsageFromSummary({
        surveyCount: 4,
        workflowCount: 2,
        popupCount: 0,
        defaultForWorkspaces: [{ id: "w1", name: "Germany" }],
        isOrganizationDefault: true,
      })
    ).toEqual({
      surveyCount: 4,
      workflowCount: 2,
      popupCount: 0,
      workspaceNames: ["Germany"],
      isOrganizationDefault: true,
    });
  });

  test("reads a refusal's usage the same way", () => {
    expect(
      getDeleteUsageFromRefusal({
        surveys: [{ id: "s1", name: "NPS", workspaceId: "w1", workspaceName: "Germany" }],
        surveyCount: 400,
        workflows: [],
        workflowCount: 7,
        popups: [],
        popupCount: 0,
        workspaces: [{ id: "w1", name: "Germany" }],
        isOrganizationDefault: false,
      })
    ).toEqual({
      surveyCount: 400,
      workflowCount: 7,
      popupCount: 0,
      workspaceNames: ["Germany"],
      isOrganizationDefault: false,
    });
  });

  test.each([
    [
      { surveyCount: 1, workflowCount: 0, popupCount: 0, workspaceNames: [], isOrganizationDefault: false },
      true,
    ],
    [
      { surveyCount: 0, workflowCount: 1, popupCount: 0, workspaceNames: [], isOrganizationDefault: false },
      true,
    ],
    [
      { surveyCount: 0, workflowCount: 0, popupCount: 1, workspaceNames: [], isOrganizationDefault: false },
      true,
    ],
    [
      {
        surveyCount: 0,
        workflowCount: 0,
        popupCount: 0,
        workspaceNames: ["Germany"],
        isOrganizationDefault: false,
      },
      true,
    ],
    [
      { surveyCount: 0, workflowCount: 0, popupCount: 0, workspaceNames: [], isOrganizationDefault: true },
      true,
    ],
    [
      { surveyCount: 0, workflowCount: 0, popupCount: 0, workspaceNames: [], isOrganizationDefault: false },
      false,
    ],
  ])("a kit with %j is in use: %s", (usage, expected) => {
    expect(isBrandKitInUse(usage)).toBe(expected);
  });

  test("offers every kit but the deleted one, in order, and none while the list is loading", () => {
    const kits = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(getReplacementOptions(kits, "b")).toEqual([{ id: "a" }, { id: "c" }]);
    expect(getReplacementOptions([{ id: "a" }], "a")).toEqual([]);
    expect(getReplacementOptions(undefined, "a")).toEqual([]);
  });
});

describe("getBrandKitUses", () => {
  test("lists surveys, workflows and Pop-ups that wear the kit, leaving out the kinds at 0", () => {
    expect(getBrandKitUses({ surveyCount: 0, workflowCount: 0, popupCount: 2 })).toEqual([
      { kind: "popup", count: 2 },
    ]);
    expect(getBrandKitUses({ surveyCount: 3, workflowCount: 1, popupCount: 0 })).toEqual([
      { kind: "survey", count: 3 },
      { kind: "workflow", count: 1 },
    ]);
    expect(getBrandKitUses({ surveyCount: 0, workflowCount: 0, popupCount: 0 })).toEqual([]);
  });
});
