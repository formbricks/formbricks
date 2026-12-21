import { mocks } from "../../__mocks__/organization-billing-fixtures";
import { describe, expect, test } from "vitest";
import {
  createPaidPlanCheckoutSession,
  previewImmediateUpgradeCharge,
  switchOrganizationToCloudPlan,
} from "../../organization-billing";

describe("organization-billing", () => {
  describe("automatic tax (VAT)", () => {
    // Free and Pro are on the current catalog; Scale is a legacy plan.
    const planTags = (plan: "free" | "pro" | "scale") =>
      plan === "scale"
        ? { formbricks_plan: plan }
        : { formbricks_catalog: "Q4_26", formbricks_catalog_plan: plan };

    const planItem = (plan: "free" | "pro" | "scale", kind: "base" | "responses") => ({
      id: `si_${plan}_${kind}`,
      current_period_end: 1742515200,
      price: {
        id: `price_${plan}_${kind === "base" ? "monthly" : "responses"}`,
        metadata: { ...planTags(plan), formbricks_price_kind: kind, formbricks_interval: "monthly" },
        product: { id: `prod_${plan}`, metadata: planTags(plan), active: true },
        recurring: { usage_type: kind === "base" ? "licensed" : "metered", interval: "month" },
      },
    });

    const mockActiveSubscription = (
      plan: "free" | "pro" | "scale",
      overrides: Record<string, unknown> = {}
    ): void => {
      mocks.getCloudPlanFromProduct.mockImplementation((product: { id?: string } | string) => {
        const productId = typeof product === "string" ? product : product.id;
        if (productId === "prod_scale") return "scale";
        return productId === "prod_free" ? "free" : "pro";
      });
      mocks.subscriptionsList.mockResolvedValue({
        data: [
          {
            id: "sub_1",
            status: "active",
            billing_cycle_anchor: 1739923200,
            cancel_at_period_end: false,
            schedule: null,
            automatic_tax: { enabled: false },
            items: {
              data:
                plan === "free"
                  ? [planItem(plan, "base")]
                  : [planItem(plan, "base"), planItem(plan, "responses")],
            },
            ...overrides,
          },
        ],
      });
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 3, monthly: { responses: 1500 } },
        usageCycleAnchor: new Date(),
        stripe: { subscriptionId: "sub_1", plan, interval: "monthly", hasPaymentMethod: true },
      });
    };

    const mockCustomerTaxStatus = (status: string) => {
      mocks.customersRetrieve.mockResolvedValue({
        id: "cus_1",
        deleted: false,
        invoice_settings: { default_payment_method: "pm_1" },
        tax: { automatic_tax: status },
      });
    };

    test("the paid-plan checkout charges tax", async () => {
      mocks.checkoutSessionsCreate.mockResolvedValue({ url: "https://checkout.stripe.test/session" });

      await createPaidPlanCheckoutSession({
        organizationId: "org_1",
        customerId: "cus_1",
        plan: "pro",
        interval: "monthly",
      });

      expect(mocks.checkoutSessionsCreate).toHaveBeenCalledWith(
        expect.objectContaining({ automatic_tax: { enabled: true } })
      );
    });

    test("an upgrade turns tax on before changing items, so the upgrade invoice carries it", async () => {
      mockActiveSubscription("free");
      mockCustomerTaxStatus("supported");

      await switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      });

      expect(mocks.customersRetrieve).toHaveBeenCalledWith("cus_1", { expand: ["tax"] });
      const updates = mocks.subscriptionsUpdate.mock.calls;
      expect(updates[0]).toEqual(["sub_1", { automatic_tax: { enabled: true } }]);
      // automatic_tax is not a pending-update attribute, so the item change must not carry it.
      const itemChange = updates.find(([, params]) => params.payment_behavior === "pending_if_incomplete");
      expect(itemChange?.[1]).not.toHaveProperty("automatic_tax");
    });

    test("an upgrade is refused before any change when Stripe cannot locate the customer", async () => {
      mockActiveSubscription("free", { cancel_at_period_end: true });
      mockCustomerTaxStatus("unrecognized_location");

      await expect(
        switchOrganizationToCloudPlan({
          organizationId: "org_1",
          customerId: "cus_1",
          targetPlan: "pro",
          targetInterval: "monthly",
        })
      ).rejects.toThrow("tax_location_required");

      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    });

    test("a trial conversion is refused before charging when Stripe cannot locate the customer", async () => {
      mockActiveSubscription("pro", { status: "trialing", default_payment_method: "pm_1" });
      mockCustomerTaxStatus("unrecognized_location");

      await expect(
        switchOrganizationToCloudPlan({
          organizationId: "org_1",
          customerId: "cus_1",
          targetPlan: "pro",
          targetInterval: "monthly",
        })
      ).rejects.toThrow("tax_location_required");

      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    });

    test("a located customer Stripe charges no tax for still gets automatic tax", async () => {
      mockActiveSubscription("free");
      mockCustomerTaxStatus("not_collecting");

      await switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      });

      expect(mocks.subscriptionsUpdate.mock.calls[0]).toEqual([
        "sub_1",
        { automatic_tax: { enabled: true } },
      ]);
    });

    test("a scheduled paid downgrade is refused before touching the subscription or its schedule", async () => {
      mockActiveSubscription("scale", { cancel_at_period_end: true });
      mockCustomerTaxStatus("unrecognized_location");

      await expect(
        switchOrganizationToCloudPlan({
          organizationId: "org_1",
          customerId: "cus_1",
          targetPlan: "pro",
          targetInterval: "monthly",
        })
      ).rejects.toThrow("tax_location_required");

      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
      expect(mocks.subscriptionSchedulesCreate).not.toHaveBeenCalled();
      expect(mocks.subscriptionSchedulesUpdate).not.toHaveBeenCalled();
    });

    test("a scheduled downgrade to Free does not need a tax location", async () => {
      mockActiveSubscription("pro");
      mockCustomerTaxStatus("unrecognized_location");

      await switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "free",
        targetInterval: "monthly",
      });

      const [, scheduleParams] = mocks.subscriptionSchedulesUpdate.mock.calls[0];
      for (const phase of scheduleParams.phases) {
        expect(phase).not.toHaveProperty("automatic_tax");
      }
    });

    test("an upgrade does not touch tax that is already on", async () => {
      mockActiveSubscription("free", { automatic_tax: { enabled: true } });
      mockCustomerTaxStatus("supported");

      await switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      });

      for (const [, params] of mocks.subscriptionsUpdate.mock.calls) {
        expect(params).not.toHaveProperty("automatic_tax");
      }
    });

    test("a scheduled downgrade keeps tax on in both phases", async () => {
      mockActiveSubscription("scale", { automatic_tax: { enabled: true } });

      await switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      });

      const [, scheduleParams] = mocks.subscriptionSchedulesUpdate.mock.calls[0];
      expect(scheduleParams.phases).toHaveLength(2);
      for (const phase of scheduleParams.phases) {
        expect(phase.automatic_tax).toEqual({ enabled: true });
      }
    });

    test("a failed tax lookup leaves a scheduled change's subscription untouched", async () => {
      mockActiveSubscription("scale", { cancel_at_period_end: true });
      mocks.customersRetrieve.mockRejectedValue(new Error("Stripe unavailable"));

      await expect(
        switchOrganizationToCloudPlan({
          organizationId: "org_1",
          customerId: "cus_1",
          targetPlan: "pro",
          targetInterval: "monthly",
        })
      ).rejects.toThrow("Stripe unavailable");

      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
      expect(mocks.subscriptionSchedulesCreate).not.toHaveBeenCalled();
    });

    describe("an intent's idempotency key", () => {
      const stripeOptions = (mock: { mock: { calls: unknown[][] } }, argIndex: number) =>
        mock.mock.calls.map((call) => call[argIndex]);

      test("goes with every write of an immediate upgrade, one key per step", async () => {
        mockActiveSubscription("free", { cancel_at_period_end: true });
        mockCustomerTaxStatus("supported");

        await switchOrganizationToCloudPlan({
          organizationId: "org_1",
          customerId: "cus_1",
          targetPlan: "pro",
          targetInterval: "monthly",
          idempotencyKey: "intent-1",
        });

        const keys = stripeOptions(mocks.subscriptionsUpdate, 2).map(
          (options) => (options as { idempotencyKey: string }).idempotencyKey
        );
        expect(keys).toEqual([
          "intent-1:prepare-subscription",
          "intent-1:subscription-items",
          "intent-1:clear-cancel-at-period-end",
        ]);
      });

      test("goes with the schedule writes of a scheduled downgrade", async () => {
        mockActiveSubscription("scale");
        mockCustomerTaxStatus("supported");

        await switchOrganizationToCloudPlan({
          organizationId: "org_1",
          customerId: "cus_1",
          targetPlan: "pro",
          targetInterval: "monthly",
          idempotencyKey: "intent-1",
        });

        expect(mocks.subscriptionSchedulesCreate).toHaveBeenCalledWith(
          { from_subscription: "sub_1" },
          { idempotencyKey: "intent-1:create-schedule" }
        );
        expect(mocks.subscriptionSchedulesUpdate).toHaveBeenCalledWith("sched_new", expect.any(Object), {
          idempotencyKey: "intent-1:update-schedule",
        });
      });

      test("leaves every write as it was without one", async () => {
        mockActiveSubscription("free", { cancel_at_period_end: true });
        mockCustomerTaxStatus("supported");

        await switchOrganizationToCloudPlan({
          organizationId: "org_1",
          customerId: "cus_1",
          targetPlan: "pro",
          targetInterval: "monthly",
        });

        expect(mocks.subscriptionsUpdate.mock.calls.every((call) => call.length === 2)).toBe(true);
      });

      test("goes with the paid-plan Checkout Session", async () => {
        mocks.checkoutSessionsCreate.mockResolvedValue({ url: "https://checkout.stripe.test/session" });

        await createPaidPlanCheckoutSession({
          organizationId: "org_1",
          customerId: "cus_1",
          plan: "pro",
          interval: "monthly",
          idempotencyKey: "intent-1",
        });

        expect(mocks.checkoutSessionsCreate).toHaveBeenCalledWith(expect.any(Object), {
          idempotencyKey: "intent-1:checkout-session",
        });
      });
    });

    test("the upgrade preview includes the tax the upgrade will charge", async () => {
      mockActiveSubscription("free");
      mockCustomerTaxStatus("supported");

      await previewImmediateUpgradeCharge({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      });

      expect(mocks.invoicesCreatePreview).toHaveBeenCalledWith(
        expect.objectContaining({ automatic_tax: { enabled: true } })
      );
    });
  });
});
