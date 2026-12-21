import { mocks } from "../../__mocks__/organization-billing-fixtures";
import { describe, expect, test } from "vitest";
import { switchOrganizationToCloudPlan, syncOrganizationBillingFromStripe } from "../../organization-billing";

describe("organization-billing", () => {
  describe("legacy plans moving to the current catalog", () => {
    const legacyItem = (plan: "hobby" | "pro" | "scale", kind: "base" | "responses") => ({
      id: `si_legacy_${plan}_${kind}`,
      current_period_end: 1742515200,
      price: {
        id: `price_legacy_${plan}_${kind}`,
        metadata: { formbricks_plan: plan, formbricks_price_kind: kind, formbricks_interval: "monthly" },
        product: { id: `prod_legacy_${plan}`, metadata: { formbricks_plan: plan }, active: true },
        recurring: { usage_type: kind === "base" ? "licensed" : "metered", interval: "month" },
      },
    });

    const mockLegacySubscription = (plan: "hobby" | "pro" | "scale"): void => {
      mocks.getCloudPlanFromProduct.mockImplementation(
        (product: { metadata?: { formbricks_plan?: string; formbricks_catalog_plan?: string } }) =>
          product.metadata?.formbricks_catalog_plan ?? product.metadata?.formbricks_plan ?? "unknown"
      );
      mocks.subscriptionsList.mockResolvedValue({
        data: [
          {
            id: "sub_legacy",
            status: "active",
            currency: "usd",
            billing_cycle_anchor: 1739923200,
            cancel_at_period_end: false,
            schedule: null,
            automatic_tax: { enabled: true },
            items: {
              data:
                plan === "hobby"
                  ? [legacyItem(plan, "base")]
                  : [legacyItem(plan, "base"), legacyItem(plan, "responses")],
            },
          },
        ],
      });
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 3, monthly: { responses: 2000 } },
        usageCycleAnchor: new Date(),
        stripe: {
          subscriptionId: "sub_legacy",
          plan,
          catalog: null,
          interval: "monthly",
          hasPaymentMethod: true,
        },
      });
      mocks.customersRetrieve.mockResolvedValue({
        id: "cus_1",
        deleted: false,
        invoice_settings: { default_payment_method: "pm_1" },
        tax: { automatic_tax: "supported" },
      });
    };

    const switchTo = (targetPlan: "free" | "pro") =>
      switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan,
        targetInterval: "monthly",
      });

    test("old Pro moves to Pro right away", async () => {
      mockLegacySubscription("pro");

      const result = await switchTo("pro");

      expect(result).toMatchObject({ mode: "immediate", pendingChange: null });
      expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(
        "sub_legacy",
        expect.objectContaining({
          items: [
            { id: "si_legacy_pro_base", deleted: true },
            { id: "si_legacy_pro_responses", deleted: true },
            { price: "price_pro_monthly", quantity: 1 },
            { price: "price_pro_responses" },
          ],
        })
      );
      expect(mocks.subscriptionSchedulesCreate).not.toHaveBeenCalled();
    });

    test("Hobby choosing Free keeps its plan", async () => {
      mockLegacySubscription("hobby");

      const result = await switchTo("free");

      expect(result).toEqual({
        mode: "immediate",
        pendingChange: null,
        clientSecret: null,
        requiresAction: false,
      });
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
      expect(mocks.subscriptionSchedulesCreate).not.toHaveBeenCalled();
    });

    test("Scale moving to Pro waits for the end of the period", async () => {
      mockLegacySubscription("scale");

      const result = await switchTo("pro");

      expect(result.mode).toBe("scheduled");
      expect(result.pendingChange).toMatchObject({ targetPlan: "pro", targetInterval: "monthly" });
      expect(mocks.subscriptionSchedulesCreate).toHaveBeenCalledWith({ from_subscription: "sub_legacy" });
    });

    test("old Pro moving to Free waits for the end of the period", async () => {
      mockLegacySubscription("pro");

      const result = await switchTo("free");

      expect(result.mode).toBe("scheduled");
      expect(result.pendingChange).toMatchObject({ targetPlan: "free" });
    });

    test("the billing sync records a legacy plan without a catalog", async () => {
      mockLegacySubscription("scale");
      mocks.entitlementsList.mockResolvedValue({ data: [], has_more: false });

      const result = await syncOrganizationBillingFromStripe("org_1");

      expect(result?.stripe).toMatchObject({ plan: "scale", catalog: null });
    });

    test("the billing sync records the catalog of a current plan", async () => {
      mockLegacySubscription("scale");
      mocks.subscriptionsList.mockResolvedValue({
        data: [
          {
            id: "sub_pro",
            status: "active",
            billing_cycle_anchor: 1739923200,
            items: {
              data: [
                {
                  price: {
                    id: "price_pro_monthly",
                    metadata: { formbricks_price_kind: "base", formbricks_interval: "monthly" },
                    product: {
                      id: "prod_pro",
                      metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" },
                    },
                    recurring: { usage_type: "licensed", interval: "month" },
                  },
                },
              ],
            },
          },
        ],
      });
      mocks.entitlementsList.mockResolvedValue({ data: [], has_more: false });

      const result = await syncOrganizationBillingFromStripe("org_1");

      expect(result?.stripe).toMatchObject({ plan: "pro", catalog: "Q4_26" });
    });
  });
});
