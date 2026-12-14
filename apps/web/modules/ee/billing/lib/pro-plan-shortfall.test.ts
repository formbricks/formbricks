import { describe, expect, test } from "vitest";
import {
  FEATURES,
  type TFeature,
  type TFeatureAccessMap,
} from "@/modules/entitlements/lib/feature-access-types";
import { getProPlanShortfall, hasProPlanShortfall } from "./pro-plan-shortfall";

// What the Q4_26 Pro carries, as the lookup's Cloud `forSaleOnline` list says.
const PRO_FEATURES: readonly TFeature[] = [
  "contacts",
  "hide-branding",
  "ai-smart-tools",
  "follow-ups",
  "custom-links-in-surveys",
  "custom-redirect-url",
  "custom-css",
  "spam-protection",
  "bulk-invite",
  "uploads-1gb",
  "brand-kits",
];
const PRO_LIMITS = { workspaces: 1, monthlyResponses: 1000 };

const accessWith = (on: readonly TFeature[]): TFeatureAccessMap =>
  Object.fromEntries(FEATURES.map((feature) => [feature, on.includes(feature) ? "on" : "hidden"])) as Record<
    TFeature,
    "on" | "hidden"
  >;

describe("getProPlanShortfall", () => {
  test("legacy Scale: lists the features Pro lacks and the higher limits it gives up", () => {
    const shortfall = getProPlanShortfall({
      featureAccess: accessWith([...PRO_FEATURES, "rbac", "quota-management", "workflows", "audit-logs"]),
      proFeatures: PRO_FEATURES,
      currentLimits: { workspaces: 3, monthlyResponses: 5000 },
      proLimits: PRO_LIMITS,
    });

    expect(shortfall).toEqual({
      features: ["quota-management", "rbac", "workflows"],
      workspaces: { current: 3, pro: 1 },
      monthlyResponses: { current: 5000, pro: 1000 },
    });
  });

  test("unlimited counts as more than Pro includes", () => {
    const shortfall = getProPlanShortfall({
      featureAccess: accessWith([]),
      proFeatures: PRO_FEATURES,
      currentLimits: { workspaces: null, monthlyResponses: null },
      proLimits: PRO_LIMITS,
    });

    expect(shortfall.workspaces).toEqual({ current: null, pro: 1 });
    expect(shortfall.monthlyResponses).toEqual({ current: null, pro: 1000 });
  });

  test("an old Pro with nothing beyond the new Pro loses nothing", () => {
    expect(
      getProPlanShortfall({
        featureAccess: accessWith(["contacts", "hide-branding", "follow-ups"]),
        proFeatures: PRO_FEATURES,
        currentLimits: { workspaces: 1, monthlyResponses: 1000 },
        proLimits: PRO_LIMITS,
      })
    ).toEqual({ features: [], workspaces: null, monthlyResponses: null });
  });

  test("features of the instance license and the contract marker are not the plan's, so never listed", () => {
    const shortfall = getProPlanShortfall({
      featureAccess: accessWith(["sso", "saml", "two-factor", "audit-logs", "contract"]),
      proFeatures: PRO_FEATURES,
      currentLimits: { workspaces: 1, monthlyResponses: 100 },
      proLimits: PRO_LIMITS,
    });

    expect(shortfall.features).toEqual([]);
  });

  test("a feature offered as an upsell is not one the plan has, so it is not lost", () => {
    const featureAccess = { ...accessWith([]), dashboards: "upsell" } as const;
    expect(
      getProPlanShortfall({
        featureAccess,
        proFeatures: PRO_FEATURES,
        currentLimits: { workspaces: 1, monthlyResponses: 100 },
        proLimits: PRO_LIMITS,
      }).features
    ).toEqual([]);
  });

  test("there is a shortfall when a feature or a single limit is lost", () => {
    const none = { features: [], workspaces: null, monthlyResponses: null };
    expect(hasProPlanShortfall(none)).toBe(false);
    expect(hasProPlanShortfall({ ...none, features: ["workflows"] })).toBe(true);
    expect(hasProPlanShortfall({ ...none, workspaces: { current: 3, pro: 1 } })).toBe(true);
    expect(hasProPlanShortfall({ ...none, monthlyResponses: { current: null, pro: 1000 } })).toBe(true);
  });
});
