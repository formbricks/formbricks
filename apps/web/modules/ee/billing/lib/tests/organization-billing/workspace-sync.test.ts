import { mocks } from "../../__mocks__/organization-billing-fixtures";
import { describe, expect, test } from "vitest";
import { syncOrganizationBillingFromStripe } from "../../organization-billing";

describe("organization-billing", () => {
  describe("extra workspaces in the billing sync (ENG-7576)", () => {
    const proItem = (interval: "month" | "year" = "month") => ({
      id: "si_base",
      quantity: 1,
      price: {
        id: interval === "month" ? "price_pro_monthly" : "price_pro_yearly",
        metadata: {
          formbricks_catalog: "Q4_26",
          formbricks_catalog_plan: "pro",
          formbricks_price_kind: "base",
        },
        product: {
          id: "prod_pro",
          metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" },
        },
        recurring: { usage_type: "licensed", interval },
      },
    });
    const workspaceItem = (quantity: number, metadata: Record<string, string>) => ({
      id: "si_workspaces",
      quantity,
      price: {
        id: "price_pro_workspaces_monthly",
        metadata: { ...metadata, formbricks_price_kind: "workspaces" },
        product: { id: "prod_pro", metadata },
        recurring: { usage_type: "licensed", interval: "month" },
      },
    });
    const currentCatalogPro = { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" };
    const syncWithItems = async (items: unknown[], entitlement = "workspace-limit-1") => {
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 1, monthly: { responses: 1000 } },
        usageCycleAnchor: new Date(),
        stripe: { lastSyncedEventId: null },
      });
      mocks.subscriptionsList.mockResolvedValue({
        data: [{ id: "sub_1", status: "active", billing_cycle_anchor: 1739923200, items: { data: items } }],
      });
      mocks.entitlementsList.mockResolvedValue({
        data: [
          { id: "ent_0", lookup_key: entitlement },
          { id: "ent_1", lookup_key: "responses-included-1000" },
        ],
        has_more: false,
      });
      return syncOrganizationBillingFromStripe("org_1", { id: "evt_new", created: 1739923300 });
    };

    test("the limit is the plan's included workspaces plus the quantity of extra workspaces", async () => {
      const result = await syncWithItems([proItem(), workspaceItem(2, currentCatalogPro)]);

      expect(result?.limits.workspaces).toBe(3);
      expect(result?.stripe?.extraWorkspaces).toEqual({
        quantity: 2,
        scheduledQuantity: null,
        scheduledAt: null,
      });
    });

    test("without extra workspaces the limit is the plan's included number", async () => {
      const result = await syncWithItems([proItem()]);

      expect(result?.limits.workspaces).toBe(1);
      expect(result?.stripe?.extraWorkspaces).toEqual({
        quantity: 0,
        scheduledQuantity: null,
        scheduledAt: null,
      });
    });

    test("a legacy plan keeps the limit its plan gives, whatever else is on the subscription", async () => {
      mocks.getCloudPlanFromProduct.mockReturnValue("scale");
      const result = await syncWithItems(
        [
          {
            id: "si_scale",
            quantity: 1,
            price: {
              id: "price_scale_monthly",
              metadata: { formbricks_plan: "scale", formbricks_price_kind: "base" },
              product: { id: "prod_scale", metadata: { formbricks_plan: "scale" } },
              recurring: { usage_type: "licensed", interval: "month" },
            },
          },
          workspaceItem(4, { formbricks_plan: "scale" }),
        ],
        "workspace-limit-5"
      );

      expect(result?.limits.workspaces).toBe(5);
    });

    test("an unlimited plan stays unlimited", async () => {
      const result = await syncWithItems(
        [proItem(), workspaceItem(2, currentCatalogPro)],
        "workspace-limit-unlimited"
      );

      expect(result?.limits.workspaces).toBeNull();
    });

    test("a lower quantity scheduled for the renewal keeps the current limit until then", async () => {
      mocks.subscriptionSchedulesRetrieve.mockResolvedValue({
        id: "sub_sched_1",
        current_phase: { start_date: 1739923200, end_date: 1742342400 },
        phases: [
          {
            start_date: 1739923200,
            end_date: 1742342400,
            items: [
              { price: "price_pro_monthly", quantity: 1 },
              { price: "price_pro_workspaces_monthly", quantity: 3 },
            ],
          },
          {
            start_date: 1742342400,
            end_date: 1744934400,
            items: [
              { price: "price_pro_monthly", quantity: 1 },
              { price: "price_pro_workspaces_monthly", quantity: 1 },
            ],
          },
        ],
      });
      mocks.pricesRetrieve.mockImplementation((priceId: string) =>
        Promise.resolve(
          priceId === "price_pro_workspaces_monthly"
            ? workspaceItem(1, currentCatalogPro).price
            : { ...proItem().price, id: priceId }
        )
      );
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 1, monthly: { responses: 1000 } },
        usageCycleAnchor: new Date(),
        stripe: { lastSyncedEventId: null },
      });
      mocks.subscriptionsList.mockResolvedValue({
        data: [
          {
            id: "sub_1",
            status: "active",
            billing_cycle_anchor: 1739923200,
            schedule: "sub_sched_1",
            items: { data: [proItem(), workspaceItem(3, currentCatalogPro)] },
          },
        ],
      });
      mocks.entitlementsList.mockResolvedValue({
        data: [{ id: "ent_0", lookup_key: "workspace-limit-1" }],
        has_more: false,
      });

      const result = await syncOrganizationBillingFromStripe("org_1", { id: "evt_new", created: 1739923300 });

      expect(result?.limits.workspaces).toBe(4);
      expect(result?.stripe?.extraWorkspaces).toEqual({
        quantity: 3,
        scheduledQuantity: 1,
        scheduledAt: new Date(1742342400 * 1000).toISOString(),
      });
      // Only the quantity changes at the renewal: this is no plan change.
      expect(result?.stripe?.pendingChange).toBeNull();
    });
  });
});
