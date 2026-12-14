import Stripe from "stripe";
import { describe, expect, test } from "vitest";
import {
  getCloudPlanFromProduct,
  getCloudPlanIdentityFromPrice,
  getCloudPlanIdentityFromProduct,
} from "./stripe-plan";

const product = (input: Partial<Stripe.Product> & Pick<Stripe.Product, "id">): Stripe.Product =>
  input as Stripe.Product;

const q4Product = (catalogPlan: string) =>
  product({
    id: `prod_q4_26_${catalogPlan}`,
    metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: catalogPlan },
  });

describe("stripe-plan", () => {
  test("maps known product metadata values to cloud plans", () => {
    expect(
      getCloudPlanFromProduct(product({ id: "prod_hobby", metadata: { formbricks_plan: "hobby" } }))
    ).toBe("hobby");
    expect(getCloudPlanFromProduct(product({ id: "prod_pro", metadata: { formbricks_plan: "pro" } }))).toBe(
      "pro"
    );
    expect(
      getCloudPlanFromProduct(product({ id: "prod_scale", metadata: { formbricks_plan: "scale" } }))
    ).toBe("scale");
    expect(
      getCloudPlanFromProduct(product({ id: "prod_custom", metadata: { formbricks_plan: "custom" } }))
    ).toBe("custom");
  });

  test("falls back to unknown for missing or unknown products", () => {
    expect(getCloudPlanFromProduct(null)).toBe("unknown");
    expect(getCloudPlanFromProduct(undefined)).toBe("unknown");
    expect(getCloudPlanFromProduct("prod_unknown")).toBe("unknown");
    expect(getCloudPlanFromProduct(product({ id: "prod_unknown", metadata: {} }))).toBe("unknown");
    expect(
      getCloudPlanFromProduct(product({ id: "prod_unknown", metadata: { formbricks_plan: "enterprise" } }))
    ).toBe("unknown");
  });

  describe("Q4_26 catalog and legacy plans", () => {
    test("reads Free and Pro of the Q4_26 catalog from formbricks_catalog_plan", () => {
      expect(getCloudPlanIdentityFromProduct(q4Product("free"))).toEqual({ plan: "free", catalog: "Q4_26" });
      expect(getCloudPlanIdentityFromProduct(q4Product("pro"))).toEqual({ plan: "pro", catalog: "Q4_26" });
    });

    test("reads the Q4_26 contract marker as a custom deal", () => {
      expect(getCloudPlanIdentityFromProduct(q4Product("contract"))).toEqual({
        plan: "custom",
        catalog: "Q4_26",
      });
    });

    test("does not read the self-hosted Pro license as a Cloud plan", () => {
      expect(getCloudPlanIdentityFromProduct(q4Product("pro_license"))).toEqual({
        plan: "unknown",
        catalog: null,
      });
    });

    test("an old product tagged formbricks_plan is a legacy plan, without a catalog", () => {
      expect(
        getCloudPlanIdentityFromProduct(product({ id: "prod_pro", metadata: { formbricks_plan: "pro" } }))
      ).toEqual({ plan: "pro", catalog: null });
      expect(
        getCloudPlanIdentityFromProduct(product({ id: "prod_hobby", metadata: { formbricks_plan: "hobby" } }))
      ).toEqual({ plan: "hobby", catalog: null });
    });

    test("the Q4_26 tags win over a formbricks_plan tag on the same product", () => {
      expect(
        getCloudPlanIdentityFromProduct(
          product({
            id: "prod_both",
            metadata: {
              formbricks_plan: "scale",
              formbricks_catalog: "Q4_26",
              formbricks_catalog_plan: "pro",
            },
          })
        )
      ).toEqual({ plan: "pro", catalog: "Q4_26" });
    });

    test("an unknown catalog or catalog plan is unknown", () => {
      expect(
        getCloudPlanIdentityFromProduct(
          product({ id: "p", metadata: { formbricks_catalog: "Q1_27", formbricks_catalog_plan: "pro" } })
        )
      ).toEqual({ plan: "unknown", catalog: null });
      expect(getCloudPlanIdentityFromProduct(q4Product("enterprise"))).toEqual({
        plan: "unknown",
        catalog: null,
      });
    });

    test("a price's own tags win over its product's", () => {
      const price = {
        id: "price_1",
        metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "free" },
        product: product({ id: "prod_x", metadata: { formbricks_plan: "hobby" } }),
      } as unknown as Stripe.Price;
      expect(getCloudPlanIdentityFromPrice(price)).toEqual({ plan: "free", catalog: "Q4_26" });

      const legacyPrice = {
        id: "price_2",
        metadata: {},
        product: product({ id: "prod_y", metadata: { formbricks_plan: "scale" } }),
      } as unknown as Stripe.Price;
      expect(getCloudPlanIdentityFromPrice(legacyPrice)).toEqual({ plan: "scale", catalog: null });
    });

    test("reads each tag from the price, else its product, as the catalog does", () => {
      // The price overrides only the plan: Pro of the product's catalog.
      const proOverride = {
        id: "price_3",
        metadata: { formbricks_catalog_plan: "pro" },
        product: q4Product("free"),
      } as unknown as Stripe.Price;
      expect(getCloudPlanIdentityFromPrice(proOverride)).toEqual({ plan: "pro", catalog: "Q4_26" });

      // A price tagged on its own, with an unexpanded product.
      const priceOnly = {
        id: "price_4",
        metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" },
        product: "prod_untagged",
      } as unknown as Stripe.Price;
      expect(getCloudPlanIdentityFromPrice(priceOnly)).toEqual({ plan: "pro", catalog: "Q4_26" });
    });
  });
});
