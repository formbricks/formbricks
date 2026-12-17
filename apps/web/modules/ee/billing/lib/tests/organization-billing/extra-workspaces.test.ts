import { mocks } from "../../__mocks__/organization-billing-fixtures";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { changeExtraWorkspaces } from "../../extra-workspaces";
import { switchOrganizationToCloudPlan } from "../../organization-billing";

describe("organization-billing", () => {
  describe("changeExtraWorkspaces (ENG-7576)", () => {
    const currentCatalogPro = { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" };
    const workspacePrice = (interval: "monthly" | "yearly") => ({
      id: `price_pro_workspaces_${interval}`,
      active: true,
      currency: "usd",
      unit_amount: interval === "monthly" ? 4900 : 58800,
      metadata: { ...currentCatalogPro, formbricks_price_kind: "workspaces", formbricks_interval: interval },
      recurring: { usage_type: "licensed", interval: interval === "monthly" ? "month" : "year" },
      product: { id: "prod_pro", active: true, metadata: currentCatalogPro },
    });
    const proBaseItem = {
      id: "si_pro_base",
      quantity: 1,
      current_period_end: 1742515200,
      price: {
        id: "price_pro_monthly",
        metadata: { ...currentCatalogPro, formbricks_price_kind: "base", formbricks_interval: "monthly" },
        product: { id: "prod_pro", metadata: currentCatalogPro, active: true },
        recurring: { usage_type: "licensed", interval: "month" },
      },
    };
    const workspaceItem = (quantity: number) => ({
      id: "si_workspaces",
      quantity,
      current_period_end: 1742515200,
      price: workspacePrice("monthly"),
    });
    const givenSubscription = (overrides: Record<string, unknown> = {}, extraWorkspaces = 0) => {
      mocks.subscriptionsList.mockResolvedValue({
        data: [
          {
            id: "sub_1",
            status: "active",
            currency: "usd",
            automatic_tax: { enabled: true },
            default_payment_method: "pm_1",
            billing_cycle_anchor: 1739923200,
            cancel_at_period_end: false,
            schedule: null,
            items: {
              data: extraWorkspaces > 0 ? [proBaseItem, workspaceItem(extraWorkspaces)] : [proBaseItem],
            },
            ...overrides,
          },
        ],
      });
    };
    const change = (quantity: number, workspacesInUse = 1, isContract = false) =>
      changeExtraWorkspaces({
        organizationId: "org_1",
        customerId: "cus_1",
        quantity,
        workspacesInUse,
        isContract,
        idempotencyKey: "extra-workspaces:org_1:key",
      });

    beforeEach(async () => {
      mocks.getCloudPlanFromProduct.mockReturnValue("pro");
      const catalogPrices = await mocks.pricesList();
      mocks.pricesList.mockResolvedValue({
        ...catalogPrices,
        data: [...catalogPrices.data, workspacePrice("monthly"), workspacePrice("yearly")],
      });
      const retrieveCatalogPrice = mocks.pricesRetrieve.getMockImplementation();
      mocks.pricesRetrieve.mockImplementation((priceId: string) =>
        Promise.resolve(
          priceId.startsWith("price_pro_workspaces_")
            ? workspacePrice(priceId.endsWith("yearly") ? "yearly" : "monthly")
            : retrieveCatalogPrice?.(priceId)
        )
      );
      mocks.entitlementsList.mockResolvedValue({
        data: [{ id: "ent_0", lookup_key: "workspace-limit-1" }],
        has_more: false,
      });
    });

    test("adds the first extra workspace now, charged pro rata", async () => {
      givenSubscription();

      const result = await change(1);

      expect(result).toEqual({ mode: "added", effectiveAt: null });
      expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(
        "sub_1",
        {
          items: [{ price: "price_pro_workspaces_monthly", quantity: 1 }],
          proration_behavior: "always_invoice",
          payment_behavior: "error_if_incomplete",
        },
        { idempotencyKey: "extra-workspaces:org_1:key:extra-workspaces" }
      );
      expect(mocks.subscriptionSchedulesUpdate).not.toHaveBeenCalled();
    });

    test("raises the number on the existing extra-workspace item", async () => {
      givenSubscription({}, 2);

      await change(3, 3);

      expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(
        "sub_1",
        expect.objectContaining({
          items: [{ id: "si_workspaces", quantity: 3 }],
          proration_behavior: "always_invoice",
        }),
        expect.anything()
      );
    });

    test("names a declined card as the refusal", async () => {
      givenSubscription();
      mocks.subscriptionsUpdate.mockRejectedValue(
        Object.assign(new Error("Your card was declined."), {
          type: "StripeCardError",
          code: "card_declined",
          decline_code: "generic_decline",
        })
      );

      await expect(change(1)).rejects.toThrow("card_declined");
    });

    test("lowers the number at the next renewal, without proration", async () => {
      givenSubscription({}, 3);

      const result = await change(1, 2);

      expect(result).toEqual({ mode: "scheduled", effectiveAt: new Date(1742515200 * 1000).toISOString() });
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
      expect(mocks.subscriptionSchedulesCreate).toHaveBeenCalledWith(
        { from_subscription: "sub_1" },
        { idempotencyKey: "extra-workspaces:org_1:key:create-schedule" }
      );
      expect(mocks.subscriptionSchedulesUpdate).toHaveBeenCalledWith(
        "sched_new",
        expect.objectContaining({
          end_behavior: "release",
          proration_behavior: "none",
          phases: [
            expect.objectContaining({
              start_date: 1739923200,
              end_date: 1742515200,
              items: [
                { price: "price_pro_monthly", quantity: 1 },
                { price: "price_pro_workspaces_monthly", quantity: 3 },
              ],
            }),
            expect.objectContaining({
              start_date: 1742515200,
              items: [
                { price: "price_pro_monthly", quantity: 1 },
                { price: "price_pro_workspaces_monthly", quantity: 1 },
              ],
            }),
          ],
        }),
        { idempotencyKey: "extra-workspaces:org_1:key:update-schedule" }
      );
    });

    test("lowering to none drops the item at the renewal", async () => {
      givenSubscription({}, 2);

      await change(0, 1);

      const phases = mocks.subscriptionSchedulesUpdate.mock.calls[0][1].phases;
      expect(phases[1].items).toEqual([{ price: "price_pro_monthly", quantity: 1 }]);
    });

    test("never lowers below the workspaces in use", async () => {
      givenSubscription({}, 3);

      await expect(change(1, 3)).rejects.toThrow("below_workspaces_in_use");
      expect(mocks.subscriptionSchedulesCreate).not.toHaveBeenCalled();
      expect(mocks.subscriptionSchedulesUpdate).not.toHaveBeenCalled();
    });

    test("adding again while a lower number is scheduled drops that schedule first", async () => {
      givenSubscription({ schedule: "sched_existing" }, 1);
      mocks.subscriptionSchedulesRetrieve.mockResolvedValue({
        id: "sched_existing",
        current_phase: { start_date: 1739923200, end_date: 1742515200 },
        phases: [
          {
            start_date: 1739923200,
            end_date: 1742515200,
            items: [
              { price: "price_pro_monthly", quantity: 1 },
              { price: "price_pro_workspaces_monthly", quantity: 1 },
            ],
          },
          {
            start_date: 1742515200,
            end_date: 1745193600,
            items: [{ price: "price_pro_monthly", quantity: 1 }],
          },
        ],
      });

      const release = Promise.withResolvers<void>();
      mocks.subscriptionSchedulesRelease.mockReturnValueOnce(release.promise);
      const addition = change(2, 2);

      await vi.waitFor(() =>
        expect(mocks.subscriptionSchedulesRelease).toHaveBeenCalledWith(
          "sched_existing",
          { preserve_cancel_date: false },
          { idempotencyKey: "extra-workspaces:org_1:key:release-schedule" }
        )
      );
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
      release.resolve();

      await addition;
      expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(
        "sub_1",
        expect.objectContaining({ items: [{ id: "si_workspaces", quantity: 2 }] }),
        expect.anything()
      );
    });

    test("a refused addition puts back the lower number scheduled for the renewal", async () => {
      givenSubscription({ schedule: "sched_existing" }, 2);
      mocks.subscriptionSchedulesRetrieve.mockResolvedValue({
        id: "sched_existing",
        current_phase: { start_date: 1739923200, end_date: 1742515200 },
        phases: [
          {
            start_date: 1742515200,
            end_date: 1745193600,
            items: [
              { price: "price_pro_monthly", quantity: 1 },
              { price: "price_pro_workspaces_monthly", quantity: 1 },
            ],
          },
        ],
      });
      mocks.subscriptionsUpdate.mockRejectedValue(
        Object.assign(new Error("Your card was declined."), {
          type: "StripeCardError",
          code: "card_declined",
          decline_code: "generic_decline",
        })
      );

      await expect(change(3, 2)).rejects.toThrow("card_declined");

      expect(mocks.subscriptionSchedulesRelease).toHaveBeenCalled();
      expect(mocks.subscriptionSchedulesCreate).toHaveBeenCalledWith(
        { from_subscription: "sub_1" },
        { idempotencyKey: "extra-workspaces:org_1:key:restore:create-schedule" }
      );
      const phases = mocks.subscriptionSchedulesUpdate.mock.calls[0][1].phases;
      expect(phases[1].items).toEqual([
        { price: "price_pro_monthly", quantity: 1 },
        { price: "price_pro_workspaces_monthly", quantity: 1 },
      ]);
    });

    test("an addition with an unknown outcome leaves the scheduled reduction dropped", async () => {
      givenSubscription({ schedule: "sched_existing" }, 2);
      mocks.subscriptionSchedulesRetrieve.mockResolvedValue({
        id: "sched_existing",
        current_phase: { start_date: 1739923200, end_date: 1742515200 },
        phases: [
          {
            start_date: 1742515200,
            end_date: 1745193600,
            items: [
              { price: "price_pro_monthly", quantity: 1 },
              { price: "price_pro_workspaces_monthly", quantity: 1 },
            ],
          },
        ],
      });
      mocks.subscriptionsUpdate.mockRejectedValue(
        Object.assign(new Error("Request timed out"), { type: "StripeConnectionError" })
      );

      await expect(change(3, 2)).rejects.toThrow("Request timed out");

      expect(mocks.subscriptionSchedulesRelease).toHaveBeenCalled();
      expect(mocks.subscriptionSchedulesCreate).not.toHaveBeenCalled();
      expect(mocks.subscriptionSchedulesUpdate).not.toHaveBeenCalled();
    });

    test("an addition for a customer without a tax location keeps the scheduled reduction", async () => {
      givenSubscription({ schedule: "sched_existing", automatic_tax: { enabled: false } }, 2);
      mocks.customersRetrieve.mockResolvedValue({
        id: "cus_1",
        deleted: false,
        invoice_settings: { default_payment_method: "pm_1" },
        tax: { automatic_tax: "unrecognized_location" },
      });

      await expect(change(3, 2)).rejects.toThrow("tax_location_required");

      expect(mocks.subscriptionSchedulesRelease).not.toHaveBeenCalled();
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    });

    test("a failed automatic-tax step puts back the lower number: the quantity write never started", async () => {
      givenSubscription({ schedule: "sched_existing", automatic_tax: { enabled: false } }, 2);
      mocks.customersRetrieve.mockResolvedValue({
        id: "cus_1",
        deleted: false,
        invoice_settings: { default_payment_method: "pm_1" },
        tax: { automatic_tax: "supported" },
      });
      mocks.subscriptionSchedulesRetrieve.mockResolvedValue({
        id: "sched_existing",
        current_phase: { start_date: 1739923200, end_date: 1742515200 },
        phases: [
          {
            start_date: 1742515200,
            end_date: 1745193600,
            items: [
              { price: "price_pro_monthly", quantity: 1 },
              { price: "price_pro_workspaces_monthly", quantity: 1 },
            ],
          },
        ],
      });
      mocks.subscriptionsUpdate.mockRejectedValueOnce(
        Object.assign(new Error("Request timed out"), { type: "StripeConnectionError" })
      );

      await expect(change(3, 2)).rejects.toThrow("Request timed out");

      expect(mocks.subscriptionsUpdate).toHaveBeenCalledTimes(1);
      expect(mocks.subscriptionsUpdate.mock.calls[0][1]).toEqual({ automatic_tax: { enabled: true } });
      expect(mocks.subscriptionSchedulesCreate).toHaveBeenCalledWith(
        { from_subscription: "sub_1" },
        { idempotencyKey: "extra-workspaces:org_1:key:restore:create-schedule" }
      );
      const phases = mocks.subscriptionSchedulesUpdate.mock.calls[0][1].phases;
      expect(phases[1].items).toEqual([
        { price: "price_pro_monthly", quantity: 1 },
        { price: "price_pro_workspaces_monthly", quantity: 1 },
      ]);
    });

    test("keeping the current number undoes a lower number scheduled for the renewal", async () => {
      givenSubscription({ schedule: "sched_existing" }, 2);
      mocks.subscriptionSchedulesRetrieve.mockResolvedValue({
        id: "sched_existing",
        current_phase: { start_date: 1739923200, end_date: 1742515200 },
        phases: [
          {
            start_date: 1742515200,
            end_date: 1745193600,
            items: [
              { price: "price_pro_monthly", quantity: 1 },
              { price: "price_pro_workspaces_monthly", quantity: 1 },
            ],
          },
        ],
      });

      const result = await change(2, 2);

      expect(result).toEqual({ mode: "kept", effectiveAt: null });
      expect(mocks.subscriptionSchedulesRelease).toHaveBeenCalledWith(
        "sched_existing",
        { preserve_cancel_date: false },
        expect.anything()
      );
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    });

    test("is refused while a plan change is pending", async () => {
      givenSubscription({ cancel_at_period_end: true });

      await expect(change(1)).rejects.toThrow("plan_change_pending");
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    });

    test("needs a card on file", async () => {
      givenSubscription({ default_payment_method: null });

      await expect(change(1)).rejects.toThrow("payment_method_required");
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    });

    test("is not offered on Free", async () => {
      const currentCatalogFree = { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "free" };
      givenSubscription({
        items: {
          data: [
            {
              ...proBaseItem,
              price: {
                ...proBaseItem.price,
                metadata: { ...currentCatalogFree, formbricks_price_kind: "base" },
                product: { id: "prod_free", metadata: currentCatalogFree, active: true },
              },
            },
          ],
        },
      });

      await expect(change(1)).rejects.toThrow("extra_workspaces_not_available");
    });

    test("is not offered on a legacy plan", async () => {
      givenSubscription({
        items: {
          data: [
            {
              ...proBaseItem,
              price: {
                ...proBaseItem.price,
                metadata: { formbricks_plan: "pro", formbricks_price_kind: "base" },
                product: { id: "prod_pro_legacy", metadata: { formbricks_plan: "pro" }, active: true },
              },
            },
          ],
        },
      });

      await expect(change(1)).rejects.toThrow("extra_workspaces_not_available");
    });

    test("is not offered to a contract, whose contract sets the number of workspaces", async () => {
      givenSubscription();

      await expect(change(1, 1, true)).rejects.toThrow("extra_workspaces_not_available");
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    });

    test("is not offered during a Pro trial", async () => {
      givenSubscription({ status: "trialing" });

      await expect(change(1)).rejects.toThrow("extra_workspaces_not_available");
    });

    test("a scheduled switch between monthly and yearly Pro keeps the extra workspaces", async () => {
      givenSubscription({}, 2);
      mocks.customersRetrieve.mockResolvedValue({
        id: "cus_1",
        deleted: false,
        invoice_settings: { default_payment_method: "pm_1" },
        currency: "usd",
      });
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 3, monthly: { responses: 1000 } },
        usageCycleAnchor: new Date(),
        stripe: { plan: "pro", catalog: "Q4_26", interval: "monthly", hasPaymentMethod: true },
      });

      const result = await switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "yearly",
      });

      expect(result.mode).toBe("scheduled");
      const phases = mocks.subscriptionSchedulesUpdate.mock.calls[0][1].phases;
      expect(phases[1].items).toEqual([
        { price: "price_pro_yearly", quantity: 1 },
        { price: "price_pro_responses" },
        { price: "price_pro_workspaces_yearly", quantity: 2 },
      ]);
    });

    test("a switch between monthly and yearly Pro keeps a lower number scheduled for the renewal", async () => {
      givenSubscription({ schedule: "sched_existing" }, 2);
      mocks.subscriptionSchedulesRetrieve.mockResolvedValue({
        id: "sched_existing",
        current_phase: { start_date: 1739923200, end_date: 1742515200 },
        phases: [
          {
            start_date: 1739923200,
            end_date: 1742515200,
            items: [
              { price: "price_pro_monthly", quantity: 1 },
              { price: "price_pro_workspaces_monthly", quantity: 2 },
            ],
          },
          {
            start_date: 1742515200,
            end_date: 1745193600,
            items: [
              { price: "price_pro_monthly", quantity: 1 },
              { price: "price_pro_workspaces_monthly", quantity: 1 },
            ],
          },
        ],
      });
      mocks.customersRetrieve.mockResolvedValue({
        id: "cus_1",
        deleted: false,
        invoice_settings: { default_payment_method: "pm_1" },
        currency: "usd",
      });
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 3, monthly: { responses: 1000 } },
        usageCycleAnchor: new Date(),
        stripe: { plan: "pro", catalog: "Q4_26", interval: "monthly", hasPaymentMethod: true },
      });

      await switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "yearly",
      });

      const phases = mocks.subscriptionSchedulesUpdate.mock.calls[0][1].phases;
      expect(phases[1].items).toContainEqual({ price: "price_pro_workspaces_yearly", quantity: 1 });
    });
  });
});
