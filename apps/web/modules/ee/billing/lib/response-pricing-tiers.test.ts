import type Stripe from "stripe";
import { describe, expect, test } from "vitest";
import {
  type TResponsePricingTier,
  getExtraResponses,
  getPricePerThousandExtraResponses,
  isResponseOverageBilledAboveLimit,
  mapStripeTiersToResponsePricingTiers,
} from "./response-pricing-tiers";

const tier = (overrides: Partial<Stripe.Price.Tier>): Stripe.Price.Tier => ({
  flat_amount: null,
  flat_amount_decimal: null,
  unit_amount: null,
  unit_amount_decimal: null,
  up_to: null,
  ...overrides,
});

describe("mapStripeTiersToResponsePricingTiers", () => {
  test("maps graduated Stripe tiers to contiguous first/last unit ranges", () => {
    const result = mapStripeTiersToResponsePricingTiers([
      tier({ up_to: 2_000, unit_amount: 0 }),
      tier({ up_to: 5_000, unit_amount: 8 }),
      tier({ up_to: null, unit_amount: 2 }),
    ]);

    expect(result).toEqual([
      { firstUnit: 0, lastUnit: 2_000, perUnitCents: 0 },
      { firstUnit: 2_001, lastUnit: 5_000, perUnitCents: 8 },
      { firstUnit: 5_001, lastUnit: null, perUnitCents: 2 },
    ]);
  });

  test("falls back to unit_amount_decimal for fractional cent prices", () => {
    const result = mapStripeTiersToResponsePricingTiers([
      tier({ up_to: 1_000, unit_amount: 0 }),
      tier({ up_to: null, unit_amount_decimal: "0.5" }),
    ]);

    expect(result).toEqual([
      { firstUnit: 0, lastUnit: 1_000, perUnitCents: 0 },
      { firstUnit: 1_001, lastUnit: null, perUnitCents: 0.5 },
    ]);
  });

  test("returns null when tiers are missing or empty", () => {
    expect(mapStripeTiersToResponsePricingTiers(undefined)).toBeNull();
    expect(mapStripeTiersToResponsePricingTiers([])).toBeNull();
  });

  test("returns null when a non-final tier is unbounded", () => {
    expect(
      mapStripeTiersToResponsePricingTiers([
        tier({ up_to: null, unit_amount: 8 }),
        tier({ up_to: 5_000, unit_amount: 2 }),
      ])
    ).toBeNull();
  });

  test("returns null when a tier has no usable unit amount", () => {
    expect(
      mapStripeTiersToResponsePricingTiers([tier({ up_to: 2_000, unit_amount: 0 }), tier({ up_to: null })])
    ).toBeNull();
  });
});

describe("isResponseOverageBilledAboveLimit", () => {
  const tiers: TResponsePricingTier[] = [
    { firstUnit: 0, lastUnit: 5_000, perUnitCents: 0 },
    { firstUnit: 5_001, lastUnit: null, perUnitCents: 4 },
  ];

  test("is true when the free first tier ends at the limit", () => {
    expect(isResponseOverageBilledAboveLimit(5_000, tiers)).toBe(true);
  });

  test("is false for unlimited responses", () => {
    expect(isResponseOverageBilledAboveLimit(null, tiers)).toBe(false);
  });

  test("is false when the free tier ends somewhere other than the limit", () => {
    expect(isResponseOverageBilledAboveLimit(10_000, tiers)).toBe(false);
  });

  test("is false when the first tier is not free", () => {
    expect(
      isResponseOverageBilledAboveLimit(5_000, [{ firstUnit: 0, lastUnit: 5_000, perUnitCents: 2 }])
    ).toBe(false);
  });

  test("is false when there are no tiers", () => {
    expect(isResponseOverageBilledAboveLimit(5_000, [])).toBe(false);
  });
});

describe("getExtraResponses", () => {
  test("counts the responses above what the plan includes this period", () => {
    expect(getExtraResponses(1250, 1000)).toBe(250);
  });

  test("is zero within the included responses, and when responses are unlimited", () => {
    expect(getExtraResponses(400, 1000)).toBe(0);
    expect(getExtraResponses(1000, 1000)).toBe(0);
    expect(getExtraResponses(9000, null)).toBe(0);
  });
});

describe("getPricePerThousandExtraResponses", () => {
  test("Pro: 1,000 included, then 4.9 cents a response reads as $49 per 1,000", () => {
    const tiers: TResponsePricingTier[] = [
      { firstUnit: 0, lastUnit: 1000, perUnitCents: 0 },
      { firstUnit: 1001, lastUnit: null, perUnitCents: 4.9 },
    ];
    expect(getPricePerThousandExtraResponses(tiers)).toBe(4900);
  });

  test("graduated rates: the first rate after the included responses applies to the next 1,000", () => {
    const tiers: TResponsePricingTier[] = [
      { firstUnit: 0, lastUnit: 5000, perUnitCents: 0 },
      { firstUnit: 5001, lastUnit: 10000, perUnitCents: 8 },
      { firstUnit: 10001, lastUnit: null, perUnitCents: 6 },
    ];
    expect(getPricePerThousandExtraResponses(tiers)).toBe(8000);
  });

  test("no rate when nothing is billed per response", () => {
    expect(getPricePerThousandExtraResponses([{ firstUnit: 0, lastUnit: null, perUnitCents: 0 }])).toBeNull();
    expect(getPricePerThousandExtraResponses([])).toBeNull();
  });
});
