import { describe, expect, test } from "vitest";
import { FEATURES, type TFeature, type TFeatureAccess, type TFeatureAccessMap } from "./feature-access-types";
import { getModuleListRows } from "./module-list";

const accessMap = (on: TFeature[], rest: TFeatureAccess = "hidden"): TFeatureAccessMap =>
  Object.fromEntries(FEATURES.map((feature) => [feature, on.includes(feature) ? "on" : rest])) as Record<
    TFeature,
    TFeatureAccess
  >;

const included = (map: TFeatureAccessMap) =>
  Object.fromEntries(getModuleListRows(map).map((row) => [row.module, row.included]));

describe("getModuleListRows", () => {
  test("lists the Experience Suite base first, then each module sold on its own", () => {
    expect(getModuleListRows(accessMap([])).map((row) => row.module)).toEqual([
      "experience-suite-base",
      "unify-feedback",
      "dashboards",
      "workflows",
      "creatives",
    ]);
  });

  test("a contract with Unify Feedback and Dashboards but not Workflows or Creatives", () => {
    const map = accessMap([
      "contract",
      "rbac",
      "audit-logs",
      "data-retention",
      "quota-management",
      "feedback-directories",
      "dashboards",
    ]);

    expect(included(map)).toEqual({
      "experience-suite-base": true,
      "unify-feedback": true,
      dashboards: true,
      workflows: false,
      creatives: false,
    });
  });

  test("the base counts as included only when every one of its features is on", () => {
    const map = accessMap(["contract", "rbac", "audit-logs", "quota-management"]);

    expect(included(map)["experience-suite-base"]).toBe(false);
  });

  test("an upsell answer is not included", () => {
    expect(included(accessMap([], "upsell")).workflows).toBe(false);
  });
});
