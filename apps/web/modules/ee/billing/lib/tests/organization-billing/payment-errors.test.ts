import { mocks } from "../../__mocks__/organization-billing-fixtures";
import { describe, expect, test } from "vitest";
import {
  setOrganizationPaymentAttemptError,
  syncOrganizationBillingFromStripe,
} from "../../organization-billing";

describe("organization-billing", () => {
  test("syncOrganizationBillingFromStripe clears a prior payment-failure banner when the plan changes", async () => {
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: { workspaces: 3, monthly: { responses: 1500 } },
      usageCycleAnchor: new Date(),
      stripe: {
        // Snapshot says "pro"; Stripe (no subscription) resolves to "free" → plan changed.
        plan: "pro",
        lastSyncedEventId: null,
        paymentAttemptError: {
          type: "failed_invoice",
          paymentIntentId: "pi_1",
          message: "x",
          createdAt: "t",
        },
      },
    });
    mocks.subscriptionsList.mockResolvedValue({ data: [] });
    mocks.entitlementsList.mockResolvedValue({ data: [], has_more: false });

    await syncOrganizationBillingFromStripe("org_1");

    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith({
      where: { organizationId: "org_1" },
      data: expect.objectContaining({
        stripe: expect.objectContaining({ paymentAttemptError: null }),
      }),
    });
  });

  test("syncOrganizationBillingFromStripe clears a prior payment-failure banner on an event-driven sync", async () => {
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: { workspaces: 3, monthly: { responses: 1500 } },
      usageCycleAnchor: new Date(),
      stripe: {
        plan: "free",
        catalog: "Q4_26",
        lastSyncedEventId: null,
        paymentAttemptError: {
          type: "failed_invoice",
          paymentIntentId: "pi_1",
          message: "x",
          createdAt: "t",
        },
      },
    });
    mocks.subscriptionsList.mockResolvedValue({ data: [] });
    mocks.entitlementsList.mockResolvedValue({ data: [], has_more: false });

    await syncOrganizationBillingFromStripe("org_1", { id: "evt_1", created: 1739923200 });

    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith({
      where: { organizationId: "org_1" },
      data: expect.objectContaining({
        stripe: expect.objectContaining({ paymentAttemptError: null }),
      }),
    });
  });

  test("syncOrganizationBillingFromStripe preserves the banner on a read-through sync with no plan change", async () => {
    const paymentAttemptError = {
      type: "failed_invoice",
      paymentIntentId: "pi_1",
      message: "x",
      createdAt: "t",
    };
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: { workspaces: 3, monthly: { responses: 1500 } },
      usageCycleAnchor: new Date(),
      // No subscription resolves back to Free, so this staleness-triggered sync
      // observes no settlement and must not dismiss the unresolved failure.
      stripe: { plan: "free", catalog: "Q4_26", lastSyncedEventId: null, paymentAttemptError },
    });
    mocks.subscriptionsList.mockResolvedValue({ data: [] });
    mocks.entitlementsList.mockResolvedValue({ data: [], has_more: false });

    await syncOrganizationBillingFromStripe("org_1");

    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith({
      where: { organizationId: "org_1" },
      data: expect.objectContaining({
        stripe: expect.objectContaining({ paymentAttemptError }),
      }),
    });
  });

  test("setOrganizationPaymentAttemptError stores the marker and invalidates the cache", async () => {
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: { workspaces: 3, monthly: { responses: 1500 } },
      usageCycleAnchor: new Date(),
      stripe: { plan: "pro" },
    });

    const error = { type: "requires_action" as const, paymentIntentId: "pi_1", message: "x", createdAt: "t" };
    await setOrganizationPaymentAttemptError("org_1", error);

    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith({
      where: { organizationId: "org_1" },
      // Preserves the rest of the snapshot (plan) while setting the marker.
      data: {
        stripe: expect.objectContaining({ plan: "pro", paymentAttemptError: error }),
      },
    });
    expect(mocks.cacheDel).toHaveBeenCalled();
  });

  test("setOrganizationPaymentAttemptError with null clears the marker", async () => {
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: { workspaces: 3, monthly: { responses: 1500 } },
      usageCycleAnchor: new Date(),
      stripe: { plan: "pro", paymentAttemptError: { type: "failed_invoice" } },
    });

    await setOrganizationPaymentAttemptError("org_1", null);

    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith({
      where: { organizationId: "org_1" },
      data: { stripe: expect.objectContaining({ paymentAttemptError: null }) },
    });
  });
});
