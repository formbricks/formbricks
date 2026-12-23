import { mocks } from "../../__mocks__/organization-billing-fixtures";
import { describe, expect, test } from "vitest";
import { switchOrganizationToCloudPlan } from "../../organization-billing";

describe("organization-billing", () => {
  test("switchOrganizationToCloudPlan rejects a paid switch from a no-card trial", async () => {
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_trial",
          status: "trialing",
          billing_cycle_anchor: 1739923200,
          cancel_at_period_end: false,
          default_payment_method: null,
          trial_end: 1742515200,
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
    mocks.customersRetrieve.mockResolvedValue({
      id: "cus_1",
      deleted: false,
      invoice_settings: { default_payment_method: null },
    });
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: { workspaces: 3, monthly: { responses: 1500 } },
      usageCycleAnchor: new Date(),
      stripe: {
        subscriptionId: "sub_trial",
        plan: "pro",
        interval: "monthly",
        subscriptionStatus: "trialing",
        hasPaymentMethod: false,
      },
    });

    await expect(
      switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      })
    ).rejects.toThrow("payment_method_required");

    // No billable conversion is attempted.
    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    expect(mocks.subscriptionSchedulesCreate).not.toHaveBeenCalled();
    expect(mocks.subscriptionSchedulesUpdate).not.toHaveBeenCalled();
  });

  test("switchOrganizationToCloudPlan allows a paid switch from a trial when the card is only on the customer", async () => {
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_trial",
          status: "trialing",
          automatic_tax: { enabled: true },
          billing_cycle_anchor: 1739923200,
          cancel_at_period_end: false,
          // No card on the subscription itself...
          default_payment_method: null,
          trial_end: 1742515200,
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
    // ...but a card is saved at the customer level, so the paid switch must be allowed through.
    mocks.customersRetrieve.mockResolvedValue({
      id: "cus_1",
      deleted: false,
      invoice_settings: { default_payment_method: "pm_customer" },
    });
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: { workspaces: 3, monthly: { responses: 1500 } },
      usageCycleAnchor: new Date(),
      stripe: {
        subscriptionId: "sub_trial",
        plan: "pro",
        interval: "monthly",
        subscriptionStatus: "trialing",
        hasPaymentMethod: false,
      },
    });

    const result = await switchOrganizationToCloudPlan({
      organizationId: "org_1",
      customerId: "cus_1",
      targetPlan: "pro",
      targetInterval: "monthly",
    });

    // Proceeds through the normal paid path instead of being rejected or cancelled.
    expect(result.mode).toBe("immediate");
    // Single update: ends the trial AND switches items at once, so the card is invoiced exactly once
    // for the target plan (a split update would double-invoice — old plan then new plan).
    expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(
      "sub_trial",
      expect.objectContaining({
        trial_end: "now",
        proration_behavior: "always_invoice",
        payment_behavior: "error_if_incomplete",
      })
    );
    // Exactly one items/trial update on the subscription (no separate trial_end-only update).
    const trialEndUpdateCalls = mocks.subscriptionsUpdate.mock.calls.filter(([id]) => id === "sub_trial");
    expect(trialEndUpdateCalls).toHaveLength(1);
    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalledWith("sub_trial", {
      cancel_at_period_end: true,
    });
  });

  test("switchOrganizationToCloudPlan converts a card-backed trial to the same paid plan instead of treating it as a no-op", async () => {
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_trial",
          status: "trialing",
          automatic_tax: { enabled: true },
          billing_cycle_anchor: 1739923200,
          cancel_at_period_end: false,
          // Card is on the subscription itself, so the paid conversion is allowed immediately.
          default_payment_method: "pm_sub",
          trial_end: 1742515200,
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
      limits: { workspaces: 3, monthly: { responses: 1500 } },
      usageCycleAnchor: new Date(),
      stripe: {
        subscriptionId: "sub_trial",
        plan: "pro",
        interval: "monthly",
        subscriptionStatus: "trialing",
        hasPaymentMethod: true,
      },
    });

    // Same plan + interval as the one being trialed: pre-change this returned a no-op; a card-backed
    // trial must instead convert to paid and charge now.
    const result = await switchOrganizationToCloudPlan({
      organizationId: "org_1",
      customerId: "cus_1",
      targetPlan: "pro",
      targetInterval: "monthly",
    });

    expect(result.mode).toBe("immediate");
    // Single update ends the trial and applies the target plan in one invoice.
    expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(
      "sub_trial",
      expect.objectContaining({
        trial_end: "now",
        proration_behavior: "always_invoice",
        payment_behavior: "error_if_incomplete",
      })
    );
    const trialUpdateCalls = mocks.subscriptionsUpdate.mock.calls.filter(([id]) => id === "sub_trial");
    expect(trialUpdateCalls).toHaveLength(1);
  });

  test("switchOrganizationToCloudPlan clears a pending hobby downgrade when converting a card-backed trial to paid", async () => {
    // A trial carrying a pending downgrade tracked via cancel_at_period_end (no schedule). Adding a
    // card and upgrading to paid Pro must supersede that pending downgrade, otherwise the Hobby card
    // keeps showing a stale "Scheduled" badge after the upgrade.
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_trial",
          status: "trialing",
          automatic_tax: { enabled: true },
          billing_cycle_anchor: 1739923200,
          // The pending hobby downgrade is tracked here, not via a schedule.
          cancel_at_period_end: true,
          default_payment_method: "pm_sub",
          trial_end: 1742515200,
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
      limits: { workspaces: 3, monthly: { responses: 1500 } },
      usageCycleAnchor: new Date(),
      stripe: {
        subscriptionId: "sub_trial",
        plan: "pro",
        interval: "monthly",
        subscriptionStatus: "trialing",
        hasPaymentMethod: true,
        pendingChange: {
          type: "plan_change",
          targetPlan: "free",
          targetInterval: "monthly",
          effectiveAt: "2026-08-11T00:00:00.000Z",
        },
      },
    });

    const result = await switchOrganizationToCloudPlan({
      organizationId: "org_1",
      customerId: "cus_1",
      targetPlan: "pro",
      targetInterval: "monthly",
    });

    expect(result.mode).toBe("immediate");
    expect(result.pendingChange).toBeNull();
    // Ends the trial and switches items in one update...
    expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(
      "sub_trial",
      expect.objectContaining({ trial_end: "now", payment_behavior: "error_if_incomplete" })
    );
    // ...clears the cancel_at_period_end that backed the pending hobby downgrade...
    expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith("sub_trial", { cancel_at_period_end: false });
    // ...and nulls the persisted pending-change snapshot so no stale "Scheduled" badge lingers.
    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          stripe: expect.objectContaining({ pendingChange: null }),
        }),
      })
    );
  });

  test("a declined upgrade keeps a trial's cancel flag, so its Hobby fallback survives", async () => {
    // Sending cancel_at_period_end false also clears cancel_at on Stripe. Only the conversion update may
    // clear it: error_if_incomplete rolls that back on a decline, a separate earlier update would not.
    // A trial carrying a pending downgrade tracked via cancel_at_period_end (no schedule). Adding a
    // card and upgrading to paid Pro must supersede that pending downgrade, otherwise the Hobby card
    // keeps showing a stale "Scheduled" badge after the upgrade.
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_trial",
          status: "trialing",
          automatic_tax: { enabled: true },
          billing_cycle_anchor: 1739923200,
          // The pending hobby downgrade is tracked here, not via a schedule.
          cancel_at_period_end: true,
          default_payment_method: "pm_sub",
          trial_end: 1742515200,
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
      limits: { workspaces: 3, monthly: { responses: 1500 } },
      usageCycleAnchor: new Date(),
      stripe: {
        subscriptionId: "sub_trial",
        plan: "pro",
        interval: "monthly",
        subscriptionStatus: "trialing",
        hasPaymentMethod: true,
        pendingChange: {
          type: "plan_change",
          targetPlan: "free",
          targetInterval: "monthly",
          effectiveAt: "2026-08-11T00:00:00.000Z",
        },
      },
    });

    mocks.subscriptionsUpdate.mockImplementation((_id: string, args: Record<string, unknown>) => {
      if (args.trial_end === "now") return Promise.reject(new Error("card_declined"));
      return Promise.resolve({});
    });

    await expect(
      switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      })
    ).rejects.toThrow("card_declined");

    const cancelFlagClears = mocks.subscriptionsUpdate.mock.calls.filter(
      ([, args]) => "cancel_at_period_end" in args || ("cancel_at" in args && args.trial_end !== "now")
    );
    expect(cancelFlagClears).toHaveLength(0);
    expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(
      "sub_trial",
      expect.objectContaining({ trial_end: "now", cancel_at: "", payment_behavior: "error_if_incomplete" })
    );
  });
});
