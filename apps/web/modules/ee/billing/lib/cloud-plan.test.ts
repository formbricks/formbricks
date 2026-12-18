import { describe, expect, test } from "vitest";
import type { TOrganizationBilling } from "@formbricks/types/organizations";
import {
  getCloudPlanDisplay,
  getCurrentCatalogPlan,
  getResponseWarning,
  hasFreeResponseWarnings,
  isLegacyCloudPlan,
} from "./cloud-plan";

type TStripe = NonNullable<TOrganizationBilling["stripe"]>;

const q4 = (plan: TStripe["plan"], extra: Partial<TStripe> = {}): TStripe => ({
  plan,
  catalog: "Q4_26",
  ...extra,
});
const legacy = (plan: TStripe["plan"], extra: Partial<TStripe> = {}): TStripe => ({ plan, ...extra });

describe("cloud-plan", () => {
  describe("legacy plans", () => {
    test("Free and Pro of the Q4_26 catalog are not legacy", () => {
      expect(isLegacyCloudPlan(q4("free"))).toBe(false);
      expect(isLegacyCloudPlan(q4("pro"))).toBe(false);
    });

    test("Hobby, the old Pro and Scale are legacy, also when synced before catalogs existed", () => {
      expect(isLegacyCloudPlan(legacy("hobby"))).toBe(true);
      expect(isLegacyCloudPlan(legacy("pro"))).toBe(true);
      expect(isLegacyCloudPlan(legacy("scale", { catalog: null }))).toBe(true);
    });

    test("custom deals and unknown plans are not legacy plans", () => {
      expect(isLegacyCloudPlan(legacy("custom"))).toBe(false);
      expect(isLegacyCloudPlan(legacy("unknown"))).toBe(false);
      expect(isLegacyCloudPlan(undefined)).toBe(false);
    });
  });

  describe("getCurrentCatalogPlan", () => {
    test("answers the plan of the current catalog only", () => {
      expect(getCurrentCatalogPlan(q4("free"))).toBe("free");
      expect(getCurrentCatalogPlan(q4("pro"))).toBe("pro");
      // The old Pro is not the Pro the app sells: a wait for "pro" after switching must not end on it.
      expect(getCurrentCatalogPlan(legacy("pro"))).toBeNull();
      expect(getCurrentCatalogPlan(legacy("hobby"))).toBeNull();
      expect(getCurrentCatalogPlan(q4("custom"))).toBeNull();
      expect(getCurrentCatalogPlan(undefined)).toBeNull();
    });
  });

  describe("getCloudPlanDisplay", () => {
    test("Hobby reads as Free and remembers it is legacy Hobby", () => {
      expect(getCloudPlanDisplay(legacy("hobby"))).toEqual({ plan: "free", legacyPlan: "hobby" });
    });

    test("the old Pro and Scale show as legacy plans", () => {
      expect(getCloudPlanDisplay(legacy("pro"))).toEqual({ plan: "legacy", legacyPlan: "pro" });
      expect(getCloudPlanDisplay(legacy("scale"))).toEqual({ plan: "legacy", legacyPlan: "scale" });
    });

    test("current Free and Pro, custom and unknown show as themselves", () => {
      expect(getCloudPlanDisplay(q4("free"))).toEqual({ plan: "free", legacyPlan: null });
      expect(getCloudPlanDisplay(q4("pro"))).toEqual({ plan: "pro", legacyPlan: null });
      expect(getCloudPlanDisplay(legacy("custom"))).toEqual({ plan: "custom", legacyPlan: null });
      expect(getCloudPlanDisplay(undefined)).toEqual({ plan: "unknown", legacyPlan: null });
    });
  });

  describe("response warnings", () => {
    test("apply to Free and legacy Hobby, not to a trial, Pro or a legacy paid plan", () => {
      expect(hasFreeResponseWarnings(q4("free"))).toBe(true);
      expect(hasFreeResponseWarnings(legacy("hobby"))).toBe(true);
      expect(hasFreeResponseWarnings(q4("pro", { subscriptionStatus: "trialing" }))).toBe(false);
      expect(hasFreeResponseWarnings(q4("pro"))).toBe(false);
      expect(hasFreeResponseWarnings(legacy("pro"))).toBe(false);
      expect(hasFreeResponseWarnings(legacy("scale"))).toBe(false);
    });

    const notShown = () => false;

    test("Free warns at 80 of its 100 included responses and again at 100", () => {
      expect(getResponseWarning(79, 100, notShown)).toBeNull();
      expect(getResponseWarning(80, 100, notShown)).toEqual({ threshold: "80_percent", limit: 100 });
      expect(getResponseWarning(100, 100, notShown)).toEqual({ threshold: "limit_reached", limit: 100 });
      // Collection never stops, so the count can pass the limit.
      expect(getResponseWarning(140, 100, notShown)).toEqual({ threshold: "limit_reached", limit: 100 });
    });

    test("legacy Hobby keeps its own 250: the warnings follow it to 200 and 250", () => {
      expect(getResponseWarning(199, 250, notShown)).toBeNull();
      expect(getResponseWarning(200, 250, notShown)).toEqual({ threshold: "80_percent", limit: 250 });
      expect(getResponseWarning(250, 250, notShown)).toEqual({ threshold: "limit_reached", limit: 250 });
    });

    test("each warning shows once; once the limit warning was shown, the 80% one never comes back", () => {
      const shown = (seen: string[]) => (threshold: string) => seen.includes(threshold);
      expect(getResponseWarning(90, 100, shown(["80_percent"]))).toBeNull();
      expect(getResponseWarning(100, 100, shown(["80_percent"]))).toEqual({
        threshold: "limit_reached",
        limit: 100,
      });
      expect(getResponseWarning(100, 100, shown(["limit_reached"]))).toBeNull();
      expect(getResponseWarning(90, 100, shown(["limit_reached"]))).toBeNull();
    });

    test("no warning without a limit", () => {
      expect(getResponseWarning(10_000, null, notShown)).toBeNull();
      expect(getResponseWarning(0, 0, notShown)).toBeNull();
    });
  });
});
