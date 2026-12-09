import { describe, expect, test } from "vitest";
import { getBillingPageView } from "./billing-page-view";

describe("getBillingPageView", () => {
  test("Free: the plan picker with a 7-day Pro trial, and the Experience Suite band", () => {
    expect(getBillingPageView({ plan: "free", isContract: false, isTrialing: false })).toEqual({
      planPicker: true,
      proTrial: true,
      experienceSuiteBand: true,
      moduleList: false,
      legacySwitchWarning: false,
    });
  });

  test("a running Pro trial is not offered another trial", () => {
    expect(getBillingPageView({ plan: "pro", isContract: false, isTrialing: true })).toMatchObject({
      planPicker: true,
      proTrial: false,
    });
  });

  test("Pro: the plan picker without a trial, and the Experience Suite band", () => {
    expect(getBillingPageView({ plan: "pro", isContract: false, isTrialing: false })).toEqual({
      planPicker: true,
      proTrial: false,
      experienceSuiteBand: true,
      moduleList: false,
      legacySwitchWarning: false,
    });
  });

  test("a legacy plan: the plan picker, the band, and a warning before it switches", () => {
    expect(getBillingPageView({ plan: "legacy", isContract: false, isTrialing: false })).toEqual({
      planPicker: true,
      proTrial: false,
      experienceSuiteBand: true,
      moduleList: false,
      legacySwitchWarning: true,
    });
  });

  test("a contract: the module list, and no plan picker, trial or band", () => {
    const contractView = {
      planPicker: false,
      proTrial: false,
      experienceSuiteBand: false,
      moduleList: true,
      legacySwitchWarning: false,
    };
    expect(getBillingPageView({ plan: "custom", isContract: true, isTrialing: false })).toEqual(contractView);
    // The `contract` feature decides, not the plan: a contract on any product reads the same.
    expect(getBillingPageView({ plan: "pro", isContract: true, isTrialing: false })).toEqual(contractView);
    expect(getBillingPageView({ plan: "legacy", isContract: true, isTrialing: false })).toEqual(contractView);
  });

  test("a custom or unknown plan without the contract marker stays self-serve and can switch", () => {
    for (const plan of ["custom", "unknown"] as const) {
      expect(getBillingPageView({ plan, isContract: false, isTrialing: false })).toEqual({
        planPicker: true,
        proTrial: false,
        experienceSuiteBand: true,
        moduleList: false,
        legacySwitchWarning: false,
      });
    }
  });
});
