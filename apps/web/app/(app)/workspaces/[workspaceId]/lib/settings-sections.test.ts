import { describe, expect, test } from "vitest";
import { FEATURES, type TFeatureAccessMap } from "@/modules/entitlements/lib/feature-access-types";
import { getHiddenSettingsItems } from "./settings-sections";

const accessMap = (overrides: Partial<TFeatureAccessMap> = {}): TFeatureAccessMap =>
  ({ ...Object.fromEntries(FEATURES.map((feature) => [feature, "on"])), ...overrides }) as TFeatureAccessMap;

describe("getHiddenSettingsItems", () => {
  test("hides Team access when roles and teams are Hidden", () => {
    expect(getHiddenSettingsItems(accessMap({ rbac: "hidden" })).teams).toBe(true);
  });

  test("keeps every feature-gated settings item while each feature is on", () => {
    expect(getHiddenSettingsItems(accessMap())).toEqual({
      contactDirectories: false,
      feedbackDirectories: false,
      dataRetention: false,
      knowledgeGraphs: false,
      teams: false,
    });
  });

  test("an instance without a key keeps Contact directories on sale and drops the rest", () => {
    // Contacts is for sale online (Upsell); feedback directories and data retention are not (Hidden).
    const hidden = getHiddenSettingsItems(
      accessMap({
        contacts: "upsell",
        "feedback-directories": "hidden",
        "data-retention": "hidden",
        "topic-labeling": "hidden",
        rbac: "hidden",
      })
    );

    expect(hidden).toEqual({
      contactDirectories: false,
      feedbackDirectories: true,
      dataRetention: true,
      knowledgeGraphs: true,
      teams: true,
    });
  });

  test("a contract without Contacts loses Contact directories", () => {
    expect(getHiddenSettingsItems(accessMap({ contacts: "hidden" }))).toEqual({
      contactDirectories: true,
      feedbackDirectories: false,
      dataRetention: false,
      knowledgeGraphs: false,
      teams: false,
    });
  });
});
