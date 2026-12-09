import { describe, expect, test } from "vitest";
import { getLicensePageView } from "./license-page-view";

describe("getLicensePageView", () => {
  test("no key: Lite first with its request, Pro beside it to buy, and the Experience Suite band", () => {
    expect(getLicensePageView({ active: false, isContract: false })).toEqual({
      liteCard: "request",
      proCard: "buy",
      experienceSuiteBand: true,
      moduleList: false,
    });
  });

  test("a Lite key: Lite reads as the current license, Pro is still for sale, and the band shows", () => {
    expect(getLicensePageView({ active: true, plan: "lite", isContract: false })).toEqual({
      liteCard: "current",
      proCard: "buy",
      experienceSuiteBand: true,
      moduleList: false,
    });
  });

  test("a Pro key: no Lite card, Pro offers another workspace instead of a sale, and the band shows", () => {
    expect(getLicensePageView({ active: true, plan: "pro", isContract: false })).toEqual({
      liteCard: null,
      proCard: "add-workspace",
      experienceSuiteBand: true,
      moduleList: false,
    });
  });

  test("a contract key: the module list and no offer at all", () => {
    expect(getLicensePageView({ active: true, isContract: true })).toEqual({
      liteCard: null,
      proCard: null,
      experienceSuiteBand: false,
      moduleList: true,
    });
  });

  test("a Lite or Pro key that is no longer active shows the offers of an instance without a key", () => {
    const community = getLicensePageView({ active: false, isContract: false });

    expect(getLicensePageView({ active: false, plan: "pro", isContract: false })).toEqual(community);
    expect(getLicensePageView({ active: false, plan: "lite", isContract: false })).toEqual(community);
  });

  test("an active key without a plan never shows an offer, even before the lookup marks it a contract", () => {
    expect(getLicensePageView({ active: true, isContract: false })).toEqual({
      liteCard: null,
      proCard: null,
      experienceSuiteBand: false,
      moduleList: true,
    });
  });

  test("offers and the module list never show together, for any key", () => {
    for (const active of [true, false]) {
      for (const plan of [undefined, "lite", "pro"] as const) {
        for (const isContract of [true, false]) {
          const view = getLicensePageView({ active, plan, isContract });
          const showsOffers = view.liteCard !== null || view.proCard !== null || view.experienceSuiteBand;
          expect(showsOffers && view.moduleList).toBe(false);
          expect(showsOffers || view.moduleList).toBe(true);
        }
      }
    }
  });
});
