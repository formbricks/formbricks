import { mocks } from "../../__mocks__/organization-billing-fixtures";
import { describe, expect, test } from "vitest";
import { switchOrganizationToCloudPlan } from "../../organization-billing";

describe("organization-billing", () => {
  test("switchOrganizationToCloudPlan updates an existing schedule in place", async () => {
    mocks.getCloudPlanFromProduct.mockImplementation((product: { id?: string } | string) => {
      const productId = typeof product === "string" ? product : product.id;
      return productId === "prod_scale" ? "scale" : "pro";
    });
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_1",
          status: "active",
          automatic_tax: { enabled: true },
          billing_cycle_anchor: 1739923200,
          cancel_at_period_end: false,
          schedule: "sched_existing",
          items: {
            data: [
              {
                id: "si_scale_base",
                current_period_end: 1742515200,
                price: {
                  id: "price_scale_monthly",
                  metadata: {
                    formbricks_plan: "scale",
                    formbricks_price_kind: "base",
                    formbricks_interval: "monthly",
                  },
                  product: { id: "prod_scale", metadata: { formbricks_plan: "scale" }, active: true },
                  recurring: { usage_type: "licensed", interval: "month" },
                },
              },
              {
                id: "si_scale_responses",
                current_period_end: 1742515200,
                price: {
                  id: "price_scale_responses",
                  metadata: {
                    formbricks_plan: "scale",
                    formbricks_price_kind: "responses",
                    formbricks_interval: "monthly",
                  },
                  product: { id: "prod_scale", metadata: { formbricks_plan: "scale" }, active: true },
                  recurring: { usage_type: "metered", interval: "month" },
                },
              },
            ],
          },
        },
      ],
    });
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: {
        workspaces: 5,
        monthly: {
          responses: 5000,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: {
        subscriptionId: "sub_1",
        plan: "scale",
        interval: "monthly",
        hasPaymentMethod: true,
        pendingChange: {
          type: "plan_change",
          targetPlan: "free",
          targetInterval: "monthly",
          effectiveAt: new Date(1742515200 * 1000).toISOString(),
        },
      },
    });

    const result = await switchOrganizationToCloudPlan({
      organizationId: "org_1",
      customerId: "cus_1",
      targetPlan: "pro",
      targetInterval: "monthly",
    });

    expect(result.mode).toBe("scheduled");
    expect(mocks.subscriptionSchedulesRelease).not.toHaveBeenCalledWith("sched_existing", {
      preserve_cancel_date: false,
    });
    expect(mocks.subscriptionSchedulesCreate).not.toHaveBeenCalled();
    expect(mocks.subscriptionSchedulesRetrieve).toHaveBeenCalledWith("sched_existing");
    expect(mocks.subscriptionSchedulesUpdate).toHaveBeenCalledWith(
      "sched_existing",
      expect.objectContaining({
        metadata: {
          organizationId: "org_1",
        },
      })
    );
  });

  test("switchOrganizationToCloudPlan returns early for the current selection without disturbing pending state", async () => {
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_1",
          status: "active",
          billing_cycle_anchor: 1739923200,
          cancel_at_period_end: false,
          schedule: "sched_existing",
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
                    active: true,
                  },
                  recurring: { usage_type: "licensed", interval: "month" },
                },
              },
            ],
          },
        },
      ],
    });

    const result = await switchOrganizationToCloudPlan({
      organizationId: "org_1",
      customerId: "cus_1",
      targetPlan: "pro",
      targetInterval: "monthly",
    });

    expect(result).toEqual({
      mode: "immediate",
      pendingChange: null,
      clientSecret: null,
      requiresAction: false,
    });
    expect(mocks.subscriptionSchedulesRelease).not.toHaveBeenCalled();
    expect(mocks.subscriptionSchedulesCreate).not.toHaveBeenCalled();
    expect(mocks.prismaOrganizationBillingUpdate).not.toHaveBeenCalled();
  });

  test("switchOrganizationToCloudPlan releases a newly created schedule when update fails", async () => {
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_1",
          status: "active",
          billing_cycle_anchor: 1739923200,
          cancel_at_period_end: false,
          schedule: null,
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
                    active: true,
                  },
                  recurring: { usage_type: "licensed", interval: "month" },
                },
              },
              {
                id: "si_pro_responses",
                current_period_end: 1742515200,
                price: {
                  id: "price_pro_responses",
                  metadata: {
                    formbricks_catalog: "Q4_26",
                    formbricks_catalog_plan: "pro",
                    formbricks_price_kind: "responses",
                    formbricks_interval: "monthly",
                  },
                  product: {
                    id: "prod_pro",
                    metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" },
                    active: true,
                  },
                  recurring: { usage_type: "metered", interval: "month" },
                },
              },
            ],
          },
        },
      ],
    });
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: {
        subscriptionId: "sub_1",
        plan: "pro",
        interval: "monthly",
        hasPaymentMethod: true,
      },
    });
    mocks.subscriptionSchedulesUpdate.mockRejectedValue(new Error("stripe update failed"));

    await expect(
      switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "free",
        targetInterval: "monthly",
      })
    ).rejects.toThrow("stripe update failed");

    expect(mocks.subscriptionSchedulesRelease).toHaveBeenCalledWith("sched_new", {
      preserve_cancel_date: false,
    });
  });

  test("switchOrganizationToCloudPlan preserves an existing schedule when replacement fails", async () => {
    mocks.getCloudPlanFromProduct.mockImplementation((product: { id?: string } | string) => {
      const productId = typeof product === "string" ? product : product.id;
      return productId === "prod_scale" ? "scale" : "pro";
    });
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_1",
          status: "active",
          automatic_tax: { enabled: true },
          billing_cycle_anchor: 1739923200,
          cancel_at_period_end: false,
          schedule: "sched_existing",
          items: {
            data: [
              {
                id: "si_scale_base",
                current_period_end: 1742515200,
                price: {
                  id: "price_scale_monthly",
                  metadata: {
                    formbricks_plan: "scale",
                    formbricks_price_kind: "base",
                    formbricks_interval: "monthly",
                  },
                  product: { id: "prod_scale", metadata: { formbricks_plan: "scale" }, active: true },
                  recurring: { usage_type: "licensed", interval: "month" },
                },
              },
              {
                id: "si_scale_responses",
                current_period_end: 1742515200,
                price: {
                  id: "price_scale_responses",
                  metadata: {
                    formbricks_plan: "scale",
                    formbricks_price_kind: "responses",
                    formbricks_interval: "monthly",
                  },
                  product: { id: "prod_scale", metadata: { formbricks_plan: "scale" }, active: true },
                  recurring: { usage_type: "metered", interval: "month" },
                },
              },
            ],
          },
        },
      ],
    });
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: {
        workspaces: 5,
        monthly: {
          responses: 5000,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: {
        subscriptionId: "sub_1",
        plan: "scale",
        interval: "monthly",
        hasPaymentMethod: true,
        pendingChange: {
          type: "plan_change",
          targetPlan: "free",
          targetInterval: "monthly",
          effectiveAt: new Date(1742515200 * 1000).toISOString(),
        },
      },
    });
    mocks.subscriptionSchedulesUpdate.mockRejectedValue(new Error("stripe update failed"));

    await expect(
      switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      })
    ).rejects.toThrow("stripe update failed");

    expect(mocks.subscriptionSchedulesRetrieve).toHaveBeenCalledWith("sched_existing");
    expect(mocks.subscriptionSchedulesRelease).not.toHaveBeenCalledWith("sched_existing", {
      preserve_cancel_date: false,
    });
    expect(mocks.subscriptionSchedulesCreate).not.toHaveBeenCalled();
  });

  test("switchOrganizationToCloudPlan restores cancel_at_period_end when scheduling fails", async () => {
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_1",
          status: "active",
          billing_cycle_anchor: 1739923200,
          cancel_at_period_end: true,
          schedule: null,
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
                    active: true,
                  },
                  recurring: { usage_type: "licensed", interval: "month" },
                },
              },
              {
                id: "si_pro_responses",
                current_period_end: 1742515200,
                price: {
                  id: "price_pro_responses",
                  metadata: {
                    formbricks_catalog: "Q4_26",
                    formbricks_catalog_plan: "pro",
                    formbricks_price_kind: "responses",
                    formbricks_interval: "monthly",
                  },
                  product: {
                    id: "prod_pro",
                    metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" },
                    active: true,
                  },
                  recurring: { usage_type: "metered", interval: "month" },
                },
              },
            ],
          },
        },
      ],
    });
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: {
        subscriptionId: "sub_1",
        plan: "pro",
        interval: "monthly",
        hasPaymentMethod: true,
      },
    });
    mocks.subscriptionSchedulesUpdate.mockRejectedValue(new Error("stripe update failed"));

    await expect(
      switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "free",
        targetInterval: "monthly",
      })
    ).rejects.toThrow("stripe update failed");

    expect(mocks.subscriptionsUpdate).toHaveBeenNthCalledWith(1, "sub_1", {
      cancel_at_period_end: false,
    });
    expect(mocks.subscriptionSchedulesRelease).toHaveBeenCalledWith("sched_new", {
      preserve_cancel_date: false,
    });
    expect(mocks.subscriptionsUpdate).toHaveBeenNthCalledWith(2, "sub_1", {
      cancel_at_period_end: true,
    });
  });

  test("switchOrganizationToCloudPlan rejects schedules without a current phase end date", async () => {
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_1",
          status: "active",
          billing_cycle_anchor: 1739923200,
          cancel_at_period_end: false,
          schedule: null,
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
                    active: true,
                  },
                  recurring: { usage_type: "licensed", interval: "month" },
                },
              },
            ],
          },
        },
      ],
    });
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: {
        subscriptionId: "sub_1",
        plan: "pro",
        interval: "monthly",
        hasPaymentMethod: true,
      },
    });
    mocks.subscriptionSchedulesCreate.mockResolvedValue({
      id: "sched_new",
      current_phase: { start_date: 1739923200, end_date: null },
      phases: [{ start_date: 1739923200, end_date: null, items: [] }],
    });

    await expect(
      switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "free",
        targetInterval: "monthly",
      })
    ).rejects.toThrow("current phase has no end date");

    expect(mocks.subscriptionSchedulesUpdate).not.toHaveBeenCalled();
  });
});
