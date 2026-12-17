import { mocks } from "../../__mocks__/organization-billing-fixtures";
import { describe, expect, test } from "vitest";
import { syncOrganizationBillingFromStripe } from "../../organization-billing";

describe("organization-billing", () => {
  test("syncOrganizationBillingFromStripe returns billing unchanged when customer is missing", async () => {
    const usageCycleAnchor = new Date("2026-04-08T07:19:10.425Z");
    const billing = {
      stripeCustomerId: null,
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor,
    };
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      ...billing,
      usageCycleAnchor,
      stripe: null,
    });

    const result = await syncOrganizationBillingFromStripe("org_1");

    expect(result).toEqual(billing);
    expect(mocks.subscriptionsList).not.toHaveBeenCalled();
  });

  // ENG-4035: copy promising "no charge" at trial end is gated on this flag, so it must mirror Stripe.
  test.each([
    { cancelAt: 1742515200, expected: true, label: "cancels at the exact trial end" },
    { cancelAt: null, expected: false, label: "has no cancellation (created before ENG-4035)" },
    { cancelAt: 1742601600, expected: false, label: "cancels after the trial end, leaving a billable gap" },
  ])(
    "syncOrganizationBillingFromStripe records trialEndsOnHobby=$expected when the trial $label",
    async ({ cancelAt, expected }) => {
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 3, monthly: { responses: 1500 } },
        usageCycleAnchor: new Date(),
        stripe: { lastSyncedEventId: null },
      });
      mocks.subscriptionsList.mockResolvedValue({
        data: [
          {
            id: "sub_trial",
            status: "trialing",
            billing_cycle_anchor: 1739923200,
            cancel_at_period_end: false,
            cancel_at: cancelAt,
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
      mocks.entitlementsList.mockResolvedValue({ data: [], has_more: false });

      await syncOrganizationBillingFromStripe("org_1");

      expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            stripe: expect.objectContaining({ subscriptionStatus: "trialing", trialEndsOnHobby: expected }),
          }),
        })
      );
    }
  );

  // ENG-7024: the usage window of a trial starts at the trial start, so the sync must store it.
  test("syncOrganizationBillingFromStripe stores the trial start and currency of a trialing subscription", async () => {
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: { workspaces: 3, monthly: { responses: 1500 } },
      usageCycleAnchor: new Date(),
      stripe: { lastSyncedEventId: null },
    });
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_trial",
          status: "trialing",
          currency: "eur",
          billing_cycle_anchor: 1742515200,
          cancel_at_period_end: false,
          cancel_at: null,
          trial_start: 1741305600,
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
    mocks.entitlementsList.mockResolvedValue({ data: [], has_more: false });

    await syncOrganizationBillingFromStripe("org_1");

    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          stripe: expect.objectContaining({ trialStart: "2025-03-07T00:00:00.000Z", currency: "eur" }),
        }),
      })
    );
  });

  test("syncOrganizationBillingFromStripe stores the Free plan of the current catalog when customer has no active subscription", async () => {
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
    mocks.subscriptionsList.mockResolvedValue({ data: [] });
    mocks.entitlementsList.mockResolvedValue({ data: [], has_more: false });

    const result = await syncOrganizationBillingFromStripe("org_1");

    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith({
      where: { organizationId: "org_1" },
      data: expect.objectContaining({
        stripeCustomerId: "cus_1",
        stripe: expect.objectContaining({
          plan: "free",
          catalog: "Q4_26",
          subscriptionStatus: null,
          subscriptionId: null,
          currency: null,
          features: [],
          lastSyncedAt: expect.any(String),
        }),
      }),
    });
    expect(result?.stripe?.plan).toBe("free");
    expect(result?.stripe?.subscriptionStatus).toBeNull();
  });

  test("syncOrganizationBillingFromStripe ignores duplicate webhook events", async () => {
    const event = { id: "evt_1", created: 1739923200 };
    const billing = {
      stripeCustomerId: "cus_1",
      stripe: {
        lastSyncedEventId: event.id,
        lastStripeEventCreatedAt: new Date(event.created * 1000).toISOString(),
      },
    };
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      ...billing,
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date(),
    });

    const result = await syncOrganizationBillingFromStripe("org_1", event);

    expect(result).toEqual(
      expect.objectContaining({
        stripeCustomerId: billing.stripeCustomerId,
        stripe: billing.stripe,
      })
    );
    expect(mocks.subscriptionsList).not.toHaveBeenCalled();
  });

  test("syncOrganizationBillingFromStripe ignores older webhook events", async () => {
    const billing = {
      stripeCustomerId: "cus_1",
      stripe: {
        lastStripeEventCreatedAt: "2026-02-20T00:00:00.000Z",
      },
    };
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      ...billing,
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: billing.stripe,
    });

    const result = await syncOrganizationBillingFromStripe("org_1", { id: "evt_old", created: 1739923200 });

    expect(result).toEqual(
      expect.objectContaining({
        stripeCustomerId: billing.stripeCustomerId,
        stripe: billing.stripe,
      })
    );
    expect(mocks.subscriptionsList).not.toHaveBeenCalled();
  });

  test("syncOrganizationBillingFromStripe stores normalized stripe snapshot", async () => {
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
                  product: {
                    id: "prod_pro",
                    metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" },
                  },
                  recurring: { usage_type: "licensed", interval: "year" },
                },
              },
            ],
          },
        },
      ],
    });
    mocks.checkoutSessionsCreate.mockResolvedValue({
      url: "https://checkout.stripe.test/session",
    });
    mocks.entitlementsList.mockResolvedValue({
      data: [
        { id: "ent_0", lookup_key: "workspace-limit-5" },
        { id: "ent_00", lookup_key: "responses-included-2000" },
        { id: "ent_000", lookup_key: "workflow-runs-included-1000" },
        { id: "ent_1", lookup_key: "custom-links-in-surveys" },
        { id: "ent_2", lookup_key: "custom-links-in-surveys" },
        { id: "ent_3", lookup_key: null },
      ],
      has_more: false,
    });

    const result = await syncOrganizationBillingFromStripe("org_1", { id: "evt_new", created: 1739923300 });

    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith({
      where: { organizationId: "org_1" },
      data: {
        stripeCustomerId: "cus_1",
        limits: {
          workspaces: 5,
          monthly: {
            responses: 2000,
            workflowRuns: 1000,
          },
        },
        stripe: expect.objectContaining({
          plan: "pro",
          subscriptionId: "sub_1",
          features: [
            "workspace-limit-5",
            "responses-included-2000",
            "workflow-runs-included-1000",
            "custom-links-in-surveys",
          ],
          lastSyncedEventId: "evt_new",
          lastStripeEventCreatedAt: expect.any(String),
          lastSyncedAt: expect.any(String),
        }),
        usageCycleAnchor: expect.any(Date),
      },
    });
    expect(result?.stripe?.plan).toBe("pro");
    expect(result?.stripe?.features).toEqual([
      "workspace-limit-5",
      "responses-included-2000",
      "workflow-runs-included-1000",
      "custom-links-in-surveys",
    ]);
    expect(result?.limits?.monthly?.workflowRuns).toBe(1000);
    expect(mocks.cacheDel).toHaveBeenCalledWith(["billing-cache-key"]);
  });

  test("syncOrganizationBillingFromStripe clears a stale workflowRuns limit when the entitlement is absent (downgrade is not sticky)", async () => {
    // Previous limits carry the Scale-era included volume; the new subscription has no
    // workflow-runs entitlement (absence is the normal state on plans without workflows).
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
          workflowRuns: 1000,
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
                  product: {
                    id: "prod_pro",
                    metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" },
                  },
                  recurring: { usage_type: "licensed", interval: "year" },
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
        { id: "ent_00", lookup_key: "responses-included-2000" },
      ],
      has_more: false,
    });

    const result = await syncOrganizationBillingFromStripe("org_1", { id: "evt_new", created: 1739923300 });

    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          limits: {
            workspaces: 5,
            monthly: {
              responses: 2000,
              workflowRuns: null,
            },
          },
        }),
      })
    );
    expect(result?.limits?.monthly?.workflowRuns).toBeNull();
  });
});
