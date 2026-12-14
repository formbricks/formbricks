import { describe, expect, test } from "vitest";
import { FEATURES, type TFeatureAccessMap } from "@/modules/entitlements/lib/feature-access-types";
import { getHiddenNavigationModules, getVisibleNavigationSections } from "./navigation-sections";

const accessMap = (overrides: Partial<TFeatureAccessMap> = {}): TFeatureAccessMap =>
  ({ ...Object.fromEntries(FEATURES.map((feature) => [feature, "on"])), ...overrides }) as TFeatureAccessMap;

describe("getHiddenNavigationModules", () => {
  test("an instance without a key hides Feedback Data, Analysis and Workflows but keeps Contacts on sale", () => {
    // What a self-hosted instance without a license key gets: Contacts is for sale (Upsell),
    // Analyze and Act are never for sale online (Hidden).
    const hidden = getHiddenNavigationModules(
      accessMap({
        contacts: "upsell",
        "feedback-directories": "hidden",
        dashboards: "hidden",
        workflows: "hidden",
        creatives: "hidden",
      })
    );

    expect(hidden).toEqual({ contacts: false, feedbackData: true, analysis: true, workflows: true });
  });

  test("a contract without Workflows or Contacts loses exactly those two items", () => {
    const hidden = getHiddenNavigationModules(accessMap({ workflows: "hidden", contacts: "hidden" }));

    expect(hidden).toEqual({ contacts: true, feedbackData: false, analysis: false, workflows: true });
  });

  test("an Upsell feature keeps its item", () => {
    expect(getHiddenNavigationModules(accessMap({ contacts: "upsell" })).contacts).toBe(false);
  });
});

describe("getVisibleNavigationSections", () => {
  test("drops hidden items and a section header with nothing left under it", () => {
    const sections = [
      {
        id: "ask",
        items: [
          { name: "Surveys", isHidden: false },
          { name: "Contacts", isHidden: true },
        ],
      },
      {
        id: "analyze",
        items: [
          { name: "Feedback Data", isHidden: true },
          { name: "Analysis", isHidden: true },
        ],
      },
      { id: "act", items: [{ name: "Workflows", isHidden: false }] },
    ];

    expect(getVisibleNavigationSections(sections)).toEqual([
      { id: "ask", items: [{ name: "Surveys", isHidden: false }] },
      { id: "act", items: [{ name: "Workflows", isHidden: false }] },
    ]);
  });
});
