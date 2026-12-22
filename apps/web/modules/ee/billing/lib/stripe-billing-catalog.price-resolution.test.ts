import {
  EXPECTED_RESPONSE_OVERAGE,
  TEST_TIMEOUT_MS,
  cacheStore,
  catalogWithProResponses,
  createPrice,
  mocks,
} from "./__mocks__/stripe-billing-catalog-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";

describe("stripe-billing-catalog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    cacheStore.clear();

    mocks.cacheWithCache.mockImplementation(async (fn: () => Promise<unknown>, key: string) => {
      if (cacheStore.has(key)) {
        return cacheStore.get(key);
      }

      const value = await fn();
      cacheStore.set(key, value);
      return value;
    });
  });

  describe("responses price resolution (ENG-1971)", () => {
    test(
      "picks the graduated price over a legacy volume price on the same plan instead of throwing",
      async () => {
        // Production shape behind FORMBRICKS-178: an untagged legacy metered volume price (newer, so
        // recency alone would pick it) next to the current graduated one. Both classify as
        // pro/responses/monthly; the old getSinglePrice threw "found 2" and 500'd the billing page.
        mocks.pricesList.mockResolvedValue({
          data: catalogWithProResponses([
            createPrice({
              id: "price_pro_responses_legacy",
              plan: "pro",
              kind: "responses",
              interval: "monthly",
              tiersMode: "volume",
              tagged: false,
              created: 1_800_000_000,
            }),
            createPrice({
              id: "price_pro_responses_graduated",
              plan: "pro",
              kind: "responses",
              interval: "monthly",
              created: 1_700_000_000,
            }),
          ]),
          has_more: false,
        });

        const { getStripeBillingCatalogDisplay, getCatalogItemsForPlan } =
          await import("./stripe-billing-catalog");

        const display = await getStripeBillingCatalogDisplay();
        expect(display.pro.monthly.responseOverage).toEqual(EXPECTED_RESPONSE_OVERAGE);
        expect(display.pro.yearly.responseOverage).toEqual(EXPECTED_RESPONSE_OVERAGE);

        // Checkout reads the same catalog item, so it provisions the same price the card displays.
        await expect(getCatalogItemsForPlan("pro", "monthly")).resolves.toEqual([
          { price: "price_pro_monthly", quantity: 1 },
          { price: "price_pro_responses_graduated" },
        ]);
        await expect(getCatalogItemsForPlan("pro", "yearly")).resolves.toEqual([
          { price: "price_pro_yearly", quantity: 1 },
          { price: "price_pro_responses_graduated" },
        ]);

        expect(mocks.loggerWarn).toHaveBeenCalledTimes(1);
        expect(mocks.loggerWarn).toHaveBeenCalledWith(
          expect.objectContaining({
            plan: "pro",
            interval: "monthly",
            chosenPriceId: "price_pro_responses_graduated",
            ignoredPriceIds: ["price_pro_responses_legacy"],
          }),
          expect.any(String)
        );
      },
      TEST_TIMEOUT_MS
    );

    test(
      "prefers an untagged graduated price over a tagged volume price, and escalates to error",
      async () => {
        // The duplicated-in-dashboard case: Stripe copies metadata, so a legacy volume price can still
        // carry formbricks_price_kind=responses while the current graduated price is untagged. Graduated
        // must outrank the tag, or the tooltip disappears again.
        mocks.pricesList.mockResolvedValue({
          data: catalogWithProResponses([
            createPrice({
              id: "price_pro_responses_tagged_volume",
              plan: "pro",
              kind: "responses",
              interval: "monthly",
              tiersMode: "volume",
              created: 1_800_000_000,
            }),
            createPrice({
              id: "price_pro_responses_untagged_graduated",
              plan: "pro",
              kind: "responses",
              interval: "monthly",
              tagged: false,
              created: 1_700_000_000,
            }),
          ]),
          has_more: false,
        });

        const { getStripeBillingCatalogDisplay, getCatalogItemsForPlan } =
          await import("./stripe-billing-catalog");

        await expect(getCatalogItemsForPlan("pro", "monthly")).resolves.toEqual([
          { price: "price_pro_monthly", quantity: 1 },
          { price: "price_pro_responses_untagged_graduated" },
        ]);
        const display = await getStripeBillingCatalogDisplay();
        expect(display.pro.monthly.responseOverage).toEqual(EXPECTED_RESPONSE_OVERAGE);

        // An untagged winner over a skipped tagged price is logged at error, not warn.
        expect(mocks.loggerWarn).not.toHaveBeenCalled();
        expect(mocks.loggerError).toHaveBeenCalledWith(
          expect.objectContaining({
            chosenPriceId: "price_pro_responses_untagged_graduated",
            chosenTiersMode: "graduated",
            ignoredPriceIds: ["price_pro_responses_tagged_volume"],
          }),
          expect.any(String)
        );
      },
      TEST_TIMEOUT_MS
    );

    test(
      "never lets an untagged graduated price on another meter outrank the tagged responses price",
      async () => {
        // getPriceKind's usage_type fallback also classifies an untagged price of a different meter as
        // "responses". It must not win on tiers_mode and be attached to checkouts; a same-meter
        // duplicate of the responses price still may.
        mocks.pricesList.mockResolvedValue({
          data: catalogWithProResponses([
            createPrice({
              id: "price_pro_responses_tagged_volume",
              plan: "pro",
              kind: "responses",
              interval: "monthly",
              tiersMode: "volume",
              meter: "mtr_responses",
            }),
            createPrice({
              id: "price_pro_foreign_meter_graduated",
              plan: "pro",
              kind: "responses",
              interval: "monthly",
              tagged: false,
              meter: "mtr_other",
              created: 1_800_000_000,
            }),
          ]),
          has_more: false,
        });

        const { getCatalogItemsForPlan } = await import("./stripe-billing-catalog");

        await expect(getCatalogItemsForPlan("pro", "monthly")).resolves.toEqual([
          { price: "price_pro_monthly", quantity: 1 },
          { price: "price_pro_responses_tagged_volume" },
        ]);
        expect(mocks.loggerWarn).toHaveBeenCalledWith(
          expect.objectContaining({ excludedPriceIds: ["price_pro_foreign_meter_graduated"] }),
          expect.any(String)
        );
      },
      TEST_TIMEOUT_MS
    );

    test(
      "still prefers an untagged graduated duplicate on the same meter as the tagged price",
      async () => {
        mocks.pricesList.mockResolvedValue({
          data: catalogWithProResponses([
            createPrice({
              id: "price_pro_responses_tagged_volume",
              plan: "pro",
              kind: "responses",
              interval: "monthly",
              tiersMode: "volume",
              meter: "mtr_responses",
            }),
            createPrice({
              id: "price_pro_responses_untagged_graduated",
              plan: "pro",
              kind: "responses",
              interval: "monthly",
              tagged: false,
              meter: "mtr_responses",
            }),
          ]),
          has_more: false,
        });

        const { getCatalogItemsForPlan } = await import("./stripe-billing-catalog");

        await expect(getCatalogItemsForPlan("pro", "monthly")).resolves.toEqual([
          { price: "price_pro_monthly", quantity: 1 },
          { price: "price_pro_responses_untagged_graduated" },
        ]);
      },
      TEST_TIMEOUT_MS
    );

    test(
      "picks the most recently created price when two graduated prices are equally tagged",
      async () => {
        mocks.pricesList.mockResolvedValue({
          data: catalogWithProResponses([
            createPrice({
              id: "price_pro_responses_old",
              plan: "pro",
              kind: "responses",
              interval: "monthly",
              created: 1_700_000_000,
            }),
            createPrice({
              id: "price_pro_responses_new",
              plan: "pro",
              kind: "responses",
              interval: "monthly",
              created: 1_750_000_000,
            }),
          ]),
          has_more: false,
        });

        const { getCatalogItemsForPlan } = await import("./stripe-billing-catalog");

        await expect(getCatalogItemsForPlan("pro", "monthly")).resolves.toEqual([
          { price: "price_pro_monthly", quantity: 1 },
          { price: "price_pro_responses_new" },
        ]);
        expect(mocks.loggerWarn).toHaveBeenCalledWith(
          expect.objectContaining({
            chosenPriceId: "price_pro_responses_new",
            ignoredPriceIds: ["price_pro_responses_old"],
          }),
          expect.any(String)
        );
      },
      TEST_TIMEOUT_MS
    );

    test(
      "prefers an explicitly tagged graduated price over a newer untagged graduated one",
      async () => {
        mocks.pricesList.mockResolvedValue({
          data: catalogWithProResponses([
            createPrice({
              id: "price_pro_responses_tagged",
              plan: "pro",
              kind: "responses",
              interval: "monthly",
              created: 1_700_000_000,
            }),
            createPrice({
              id: "price_pro_responses_untagged",
              plan: "pro",
              kind: "responses",
              interval: "monthly",
              tagged: false,
              created: 1_800_000_000,
            }),
          ]),
          has_more: false,
        });

        const { getCatalogItemsForPlan } = await import("./stripe-billing-catalog");

        await expect(getCatalogItemsForPlan("pro", "monthly")).resolves.toEqual([
          { price: "price_pro_monthly", quantity: 1 },
          { price: "price_pro_responses_tagged" },
        ]);
      },
      TEST_TIMEOUT_MS
    );

    test(
      "keeps responseOverage null when the only responses price is volume-mode, without warning",
      async () => {
        mocks.pricesList.mockResolvedValue({
          data: catalogWithProResponses([
            createPrice({
              id: "price_pro_responses",
              plan: "pro",
              kind: "responses",
              interval: "monthly",
              tiersMode: "volume",
            }),
          ]),
          has_more: false,
        });

        const { getStripeBillingCatalogDisplay } = await import("./stripe-billing-catalog");
        const display = await getStripeBillingCatalogDisplay();

        expect(display.pro.monthly.responseOverage).toBeNull();
        expect(mocks.loggerWarn).not.toHaveBeenCalled();
      },
      TEST_TIMEOUT_MS
    );

    test(
      "still fails the catalog when a plan has no responses price at all",
      async () => {
        mocks.pricesList.mockResolvedValue({
          data: catalogWithProResponses([]),
          has_more: false,
        });

        const { getCatalogItemsForPlan } = await import("./stripe-billing-catalog");

        await expect(getCatalogItemsForPlan("pro", "monthly")).rejects.toThrow(
          "Expected a Stripe price for pro/responses/monthly, but found 0"
        );
      },
      TEST_TIMEOUT_MS
    );
  });

  test(
    "fails fast when the catalog is incomplete",
    async () => {
      mocks.pricesList.mockResolvedValue({
        data: [createPrice({ id: "price_free_monthly", plan: "free", kind: "base", interval: "monthly" })],
        has_more: false,
      });

      const { getCatalogItemsForPlan } = await import("./stripe-billing-catalog");

      await expect(getCatalogItemsForPlan("pro", "monthly")).rejects.toThrow(
        "Expected exactly one Stripe price for pro/base/monthly, but found 0"
      );
    },
    TEST_TIMEOUT_MS
  );

  test(
    "reuses the shared cached catalog across module reloads",
    async () => {
      mocks.pricesList.mockResolvedValue({
        data: [
          createPrice({ id: "price_free_monthly", plan: "free", kind: "base", interval: "monthly" }),
          createPrice({ id: "price_pro_monthly", plan: "pro", kind: "base", interval: "monthly" }),
          createPrice({ id: "price_pro_yearly", plan: "pro", kind: "base", interval: "yearly" }),
          createPrice({ id: "price_pro_responses", plan: "pro", kind: "responses", interval: "monthly" }),
        ],
        has_more: false,
      });

      const firstModule = await import("./stripe-billing-catalog");
      await firstModule.getStripeBillingCatalogDisplay();

      vi.resetModules();

      const secondModule = await import("./stripe-billing-catalog");
      await secondModule.getStripeBillingCatalogDisplay();

      expect(mocks.pricesList).toHaveBeenCalledTimes(1);
      expect(mocks.cacheWithCache).toHaveBeenCalledTimes(2);
    },
    TEST_TIMEOUT_MS
  );

  test(
    "falls back to direct Stripe fetch when shared cache is unavailable",
    async () => {
      mocks.pricesList.mockResolvedValue({
        data: [
          createPrice({ id: "price_free_monthly", plan: "free", kind: "base", interval: "monthly" }),
          createPrice({ id: "price_pro_monthly", plan: "pro", kind: "base", interval: "monthly" }),
          createPrice({ id: "price_pro_yearly", plan: "pro", kind: "base", interval: "yearly" }),
          createPrice({ id: "price_pro_responses", plan: "pro", kind: "responses", interval: "monthly" }),
        ],
        has_more: false,
      });
      mocks.cacheWithCache.mockImplementationOnce(async (fn: () => Promise<unknown>) => await fn());

      const { getStripeBillingCatalogDisplay } = await import("./stripe-billing-catalog");

      await expect(getStripeBillingCatalogDisplay()).resolves.toMatchObject({
        free: {
          monthly: {
            plan: "free",
          },
        },
      });
      expect(mocks.pricesList).toHaveBeenCalledTimes(1);
    },
    TEST_TIMEOUT_MS
  );

  test("resolves a subscription's plan from its prices' own tags, not only its products'", async () => {
    const { resolveCloudPlanFromSubscription } = await import("./stripe-billing-catalog");

    expect(
      resolveCloudPlanFromSubscription({
        items: {
          data: [
            {
              price: {
                metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" },
                product: "prod_untagged",
              },
            },
          ],
        },
      })
    ).toEqual({ plan: "pro", catalog: "Q4_26" });
  });
});
