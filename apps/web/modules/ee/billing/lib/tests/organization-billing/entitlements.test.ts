import { mocks } from "../../__mocks__/organization-billing-fixtures";
import { describe, expect, test } from "vitest";
import { addOptimisticBillingFeature, syncOrganizationBillingFromStripe } from "../../organization-billing";

describe("organization-billing", () => {
  test("syncOrganizationBillingFromStripe stores unlimited responses when entitlement is unlimited", async () => {
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: { lastSyncedEventId: null },
    });
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_1",
          status: "active",
          billing_cycle_anchor: 1739923200,
          items: {
            data: [
              {
                price: {
                  metadata: {},
                  product: { id: "prod_scale", metadata: { formbricks_plan: "scale" } },
                  recurring: { usage_type: "licensed", interval: "month" },
                },
              },
            ],
          },
        },
      ],
    });
    mocks.entitlementsList.mockResolvedValue({
      data: [
        { id: "ent_0", lookup_key: "workspace-limit-5" },
        { id: "ent_1", lookup_key: "responses-included-unlimited" },
      ],
      has_more: false,
    });

    const result = await syncOrganizationBillingFromStripe("org_1", {
      id: "evt_unlimited",
      created: 1739923300,
    });

    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith({
      where: { organizationId: "org_1" },
      data: expect.objectContaining({
        limits: {
          workspaces: 5,
          monthly: {
            responses: null,
            workflowRuns: null,
          },
        },
        stripe: expect.objectContaining({
          features: ["workspace-limit-5", "responses-included-unlimited"],
          lastSyncedEventId: "evt_unlimited",
        }),
      }),
    });
    expect(result?.limits.monthly.responses).toBeNull();
    expect(result?.stripe?.features).toEqual(["workspace-limit-5", "responses-included-unlimited"]);
  });

  test("syncOrganizationBillingFromStripe mirrors a pending downgrade from subscription schedule", async () => {
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: { lastSyncedEventId: null },
    });
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_1",
          status: "active",
          billing_cycle_anchor: 1739923200,
          cancel_at_period_end: false,
          schedule: { id: "sched_1" },
          items: {
            data: [
              {
                id: "si_pro_base",
                current_period_end: 1742515200,
                price: {
                  id: "price_pro_monthly",
                  metadata: {
                    formbricks_catalog: "Q4_26",
                    formbricks_catalog_plan: "pro",
                    formbricks_price_kind: "base",
                    formbricks_interval: "monthly",
                  },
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
    mocks.subscriptionSchedulesRetrieve.mockResolvedValue({
      id: "sched_1",
      current_phase: { start_date: 1739923200, end_date: 1742515200 },
      phases: [
        {
          start_date: 1739923200,
          end_date: 1742515200,
          items: [{ price: "price_pro_monthly", quantity: 1 }],
        },
        {
          start_date: 1742515200,
          items: [{ price: "price_hobby_monthly", quantity: 1 }],
        },
      ],
    });

    const result = await syncOrganizationBillingFromStripe("org_1", {
      id: "evt_schedule",
      created: 1739923300,
    });

    expect(mocks.subscriptionsList).toHaveBeenCalledWith({
      customer: "cus_1",
      status: "all",
      limit: 20,
      expand: ["data.schedule"],
    });
    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith({
      where: { organizationId: "org_1" },
      data: {
        stripeCustomerId: "cus_1",
        limits: {
          workspaces: 3,
          monthly: {
            responses: 1500,
            workflowRuns: null,
          },
        },
        stripe: expect.objectContaining({
          plan: "pro",
          pendingChange: {
            type: "plan_change",
            targetPlan: "free",
            targetInterval: "monthly",
            effectiveAt: new Date(1742515200 * 1000).toISOString(),
          },
        }),
        usageCycleAnchor: expect.any(Date),
      },
    });
    expect(result?.stripe?.pendingChange).toEqual({
      type: "plan_change",
      targetPlan: "free",
      targetInterval: "monthly",
      effectiveAt: new Date(1742515200 * 1000).toISOString(),
    });
  });

  test("syncOrganizationBillingFromStripe prefers unlimited responses over numeric response entitlements", async () => {
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: {},
    });
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_1",
          status: "active",
          billing_cycle_anchor: 1739923200,
          items: {
            data: [
              {
                price: {
                  metadata: {},
                  product: { id: "prod_scale", metadata: { formbricks_plan: "scale" } },
                  recurring: { usage_type: "licensed", interval: "month" },
                },
              },
            ],
          },
        },
      ],
    });
    mocks.entitlementsList.mockResolvedValue({
      data: [
        { id: "ent_0", lookup_key: "responses-included-500" },
        { id: "ent_1", lookup_key: "responses-included-unlimited" },
      ],
      has_more: false,
    });

    const result = await syncOrganizationBillingFromStripe("org_1");

    expect(result?.limits.monthly.responses).toBeNull();
    expect(result?.stripe?.features).toEqual(["responses-included-500", "responses-included-unlimited"]);
  });

  test("syncOrganizationBillingFromStripe preserves previous response limit when no response entitlement exists", async () => {
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: {
        workspaces: 3,
        monthly: {
          responses: 500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: {},
    });
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_1",
          status: "active",
          billing_cycle_anchor: 1739923200,
          items: {
            data: [
              {
                price: {
                  metadata: {},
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
    mocks.entitlementsList.mockResolvedValue({
      data: [{ id: "ent_0", lookup_key: "workspace-limit-5" }],
      has_more: false,
    });

    const result = await syncOrganizationBillingFromStripe("org_1");

    expect(result?.limits.monthly.responses).toBe(500);
    expect(result?.stripe?.features).toEqual(["workspace-limit-5"]);
  });

  test("syncOrganizationBillingFromStripe prefers higher-tier active subscription over Free", async () => {
    mocks.getCloudPlanFromProduct.mockImplementation(
      (product: { metadata?: { formbricks_catalog_plan?: string } }) => {
        if (product.metadata?.formbricks_catalog_plan === "free") return "free";
        if (product.metadata?.formbricks_catalog_plan === "pro") return "pro";
        return "unknown";
      }
    );
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: {},
    });
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_pro",
          created: 1739923100,
          status: "active",
          billing_cycle_anchor: 1739923100,
          items: {
            data: [
              {
                price: {
                  metadata: {},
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
        {
          id: "sub_hobby",
          created: 1739923200,
          status: "active",
          billing_cycle_anchor: 1739923200,
          items: {
            data: [
              {
                price: {
                  metadata: {},
                  product: {
                    id: "prod_hobby",
                    metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "free" },
                  },
                  recurring: { usage_type: "licensed", interval: "month" },
                },
              },
            ],
          },
        },
      ],
    });

    const result = await syncOrganizationBillingFromStripe("org_1");

    expect(result?.stripe?.subscriptionId).toBe("sub_pro");
    expect(result?.stripe?.plan).toBe("pro");
  });

  describe("addOptimisticBillingFeature", () => {
    test("adds the feature when it is not already present and preserves every other stripe field", async () => {
      const existingStripe = {
        plan: "pro",
        interval: "monthly",
        subscriptionStatus: "trialing",
        subscriptionId: "sub_123",
        hasPaymentMethod: false,
        features: ["existing-feature"],
        pendingChange: null,
        lastStripeEventCreatedAt: null,
        lastSyncedAt: "2024-01-01T00:00:00.000Z",
        lastSyncedEventId: null,
        trialEnd: "2024-02-01T00:00:00.000Z",
      };
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 3, monthly: { responses: 1500 } },
        usageCycleAnchor: new Date("2024-01-01"),
        stripe: existingStripe,
      });

      await addOptimisticBillingFeature("org_1", "ai-smart-tools");

      expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith({
        where: { organizationId: "org_1" },
        data: {
          stripe: {
            ...existingStripe,
            features: ["existing-feature", "ai-smart-tools"],
          },
        },
      });
      expect(mocks.cacheDel).toHaveBeenCalled();
    });

    test("is a no-op when the feature is already present", async () => {
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 3, monthly: { responses: 1500 } },
        usageCycleAnchor: new Date("2024-01-01"),
        stripe: {
          lastSyncedAt: "2024-01-01T00:00:00.000Z",
          features: ["ai-smart-tools", "contacts"],
        },
      });

      await addOptimisticBillingFeature("org_1", "ai-smart-tools");

      expect(mocks.prismaOrganizationBillingUpdate).not.toHaveBeenCalled();
      expect(mocks.cacheDel).not.toHaveBeenCalled();
    });

    test("is a no-op when no billing record exists", async () => {
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue(null);
      mocks.prismaOrganizationFindUnique.mockResolvedValue(null);

      await addOptimisticBillingFeature("org_1", "ai-smart-tools");

      expect(mocks.prismaOrganizationBillingUpdate).not.toHaveBeenCalled();
      expect(mocks.cacheDel).not.toHaveBeenCalled();
    });

    test("is a no-op when the billing snapshot has no stripe object", async () => {
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: null,
        limits: { workspaces: 3, monthly: { responses: 1500 } },
        usageCycleAnchor: new Date("2024-01-01"),
        stripe: null,
      });

      await addOptimisticBillingFeature("org_1", "ai-smart-tools");

      expect(mocks.prismaOrganizationBillingUpdate).not.toHaveBeenCalled();
      expect(mocks.cacheDel).not.toHaveBeenCalled();
    });
  });
});
