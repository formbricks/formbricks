import { describe, expect, test } from "vitest";
import { getPlanSwitchTiming, isOtherCurrency } from "./plan-picker";

describe("getPlanSwitchTiming", () => {
  test("a plan billed in another currency is replaced now, as the server's currency check does", () => {
    const eurToUsd = { subscriptionCurrency: "eur", targetCurrency: "USD" };
    expect(
      getPlanSwitchTiming({ plan: "free", currentCloudPlan: "legacy", legacyPlan: "pro", ...eurToUsd })
    ).toBe("switch_plan_now");
    expect(
      getPlanSwitchTiming({ plan: "pro", currentCloudPlan: "legacy", legacyPlan: "scale", ...eurToUsd })
    ).toBe("switch_plan_now");
    expect(
      getPlanSwitchTiming({ plan: "pro", currentCloudPlan: "free", legacyPlan: null, ...eurToUsd })
    ).toBe("upgrade_now");
  });

  test("the same currency, or an unknown one, keeps the old Pro's move to Free at the period end", () => {
    expect(
      getPlanSwitchTiming({
        plan: "free",
        currentCloudPlan: "legacy",
        legacyPlan: "pro",
        subscriptionCurrency: "usd",
        targetCurrency: "usd",
      })
    ).toBe("switch_at_period_end");
    expect(
      getPlanSwitchTiming({
        plan: "free",
        currentCloudPlan: "legacy",
        legacyPlan: "pro",
        subscriptionCurrency: null,
      })
    ).toBe("switch_at_period_end");
  });

  test("the old Pro switches to Pro now and moves to Free at the period end, as the server does", () => {
    expect(getPlanSwitchTiming({ plan: "pro", currentCloudPlan: "legacy", legacyPlan: "pro" })).toBe(
      "switch_plan_now"
    );
    expect(getPlanSwitchTiming({ plan: "free", currentCloudPlan: "legacy", legacyPlan: "pro" })).toBe(
      "switch_at_period_end"
    );
  });

  test("Scale moves to Pro or Free at the period end", () => {
    expect(getPlanSwitchTiming({ plan: "pro", currentCloudPlan: "legacy", legacyPlan: "scale" })).toBe(
      "switch_at_period_end"
    );
    expect(getPlanSwitchTiming({ plan: "free", currentCloudPlan: "legacy", legacyPlan: "scale" })).toBe(
      "switch_at_period_end"
    );
  });

  test("Free upgrades to Pro now, Pro moves to Free at the period end", () => {
    expect(getPlanSwitchTiming({ plan: "pro", currentCloudPlan: "free", legacyPlan: null })).toBe(
      "upgrade_now"
    );
    expect(getPlanSwitchTiming({ plan: "free", currentCloudPlan: "pro", legacyPlan: null })).toBe(
      "switch_at_period_end"
    );
  });

  test("a custom or unknown plan switches now", () => {
    expect(getPlanSwitchTiming({ plan: "free", currentCloudPlan: "custom", legacyPlan: null })).toBe(
      "switch_plan_now"
    );
    expect(getPlanSwitchTiming({ plan: "pro", currentCloudPlan: "unknown", legacyPlan: null })).toBe(
      "switch_plan_now"
    );
  });
});

describe("isOtherCurrency", () => {
  test("a subscription billed in EUR is in another currency than a USD price", () => {
    expect(isOtherCurrency("eur", "usd")).toBe(true);
  });

  test("the same currency in any case, or an unknown one, is not", () => {
    expect(isOtherCurrency("usd", "USD")).toBe(false);
    expect(isOtherCurrency(null, "usd")).toBe(false);
    expect(isOtherCurrency("eur", null)).toBe(false);
  });
});
