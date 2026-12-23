import { mocks, recentSetupCheckout } from "../../__mocks__/organization-billing-fixtures";
import { describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { applySetupCheckoutUpgrade, createPaidPlanCheckoutSession } from "../../organization-billing";

describe("organization-billing", () => {
  test("createPaidPlanCheckoutSession rejects mixed-interval yearly checkout", async () => {
    await expect(
      createPaidPlanCheckoutSession({
        organizationId: "org_1",
        customerId: "cus_1",
        plan: "pro",
        interval: "yearly",
      })
    ).rejects.toThrow("mixed_interval_checkout_unsupported");

    expect(mocks.checkoutSessionsCreate).not.toHaveBeenCalled();
  });

  const mockHobbySubscriptionForUpgrade = () => {
    mocks.getCloudPlanFromProduct.mockImplementation((product: { id?: string } | string) => {
      const productId = typeof product === "string" ? product : product.id;
      return productId === "prod_hobby" ? "free" : "pro";
    });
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
                id: "si_hobby_base",
                current_period_end: 1742515200,
                price: {
                  id: "price_hobby_monthly",
                  metadata: {
                    formbricks_catalog: "Q4_26",
                    formbricks_catalog_plan: "free",
                    formbricks_price_kind: "base",
                    formbricks_interval: "monthly",
                  },
                  product: {
                    id: "prod_hobby",
                    metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "free" },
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
      limits: { workspaces: 1, monthly: { responses: 500 } },
      usageCycleAnchor: new Date(),
      stripe: { subscriptionId: "sub_1", plan: "free", interval: "monthly", hasPaymentMethod: false },
    });
  };

  test("applySetupCheckoutUpgrade attaches the saved card then upgrades hobby to pro", async () => {
    mockHobbySubscriptionForUpgrade();
    // The setup checkout collected the billing address, so Stripe can place the customer for tax.
    mocks.customersRetrieve.mockResolvedValue({
      id: "cus_1",
      deleted: false,
      invoice_settings: { default_payment_method: "pm_1" },
      tax: { automatic_tax: "supported" },
    });
    mocks.checkoutSessionsRetrieve.mockResolvedValue({
      ...recentSetupCheckout(),
      mode: "setup",
      status: "complete",
      customer: "cus_1",
      setup_intent: { payment_method: "pm_1" },
      metadata: {
        organizationId: "org_1",
        subscriptionId: "sub_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      },
    });

    const customerCard = Promise.withResolvers<void>();
    const subscriptionCard = Promise.withResolvers<void>();
    mocks.customersUpdate.mockReturnValueOnce(customerCard.promise);
    mocks.subscriptionsUpdate.mockReturnValueOnce(subscriptionCard.promise);

    const upgrade = applySetupCheckoutUpgrade({ organizationId: "org_1", checkoutSessionId: "cs_1" });

    await vi.waitFor(() =>
      expect(mocks.customersUpdate).toHaveBeenCalledWith("cus_1", {
        invoice_settings: { default_payment_method: "pm_1" },
      })
    );
    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    customerCard.resolve();

    await vi.waitFor(() => expect(mocks.subscriptionsUpdate).toHaveBeenCalled());
    expect(mocks.subscriptionsUpdate).toHaveBeenCalledExactlyOnceWith("sub_1", {
      default_payment_method: "pm_1",
    });
    subscriptionCard.resolve();

    const result = await upgrade;
    expect(result.targetPlan).toBe("pro");
    expect(result.mode).toBe("immediate");
    // Upgrade uses pending_if_incomplete so the plan is granted only once paid.
    expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(
      "sub_1",
      expect.objectContaining({
        payment_behavior: "pending_if_incomplete",
        proration_behavior: "always_invoice",
      })
    );
  });

  test("applySetupCheckoutUpgrade rejects a session belonging to another organization", async () => {
    // The org's billing record owns the session's customer, so only the metadata guard can reject.
    mockHobbySubscriptionForUpgrade();
    mocks.checkoutSessionsRetrieve.mockResolvedValue({
      ...recentSetupCheckout(),
      mode: "setup",
      status: "complete",
      customer: "cus_1",
      setup_intent: { payment_method: "pm_1" },
      metadata: { organizationId: "org_other", targetPlan: "pro", targetInterval: "monthly" },
    });

    await expect(
      applySetupCheckoutUpgrade({ organizationId: "org_1", checkoutSessionId: "cs_1" })
    ).rejects.toThrow("checkout_session_mismatch");
    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
  });

  test("applySetupCheckoutUpgrade is a no-op without a valid target plan", async () => {
    mocks.checkoutSessionsRetrieve.mockResolvedValue({
      ...recentSetupCheckout(),
      mode: "setup",
      status: "complete",
      customer: "cus_1",
      setup_intent: { payment_method: "pm_1" },
      metadata: { organizationId: "org_1", targetPlan: "free", targetInterval: "monthly" },
    });

    const result = await applySetupCheckoutUpgrade({ organizationId: "org_1", checkoutSessionId: "cs_1" });

    expect(result.targetPlan).toBeNull();
    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
  });

  // ENG-7090: a setup checkout is fulfilled once, shortly after it completes. A replay of an old
  // session must not re-attach its card or re-apply its plan change.
  describe("applySetupCheckoutUpgrade replay protection", () => {
    const proSetupCheckout = (overrides: Record<string, unknown> = {}) => ({
      ...recentSetupCheckout(),
      mode: "setup",
      status: "complete",
      customer: "cus_1",
      setup_intent: { payment_method: "pm_1" },
      metadata: {
        organizationId: "org_1",
        subscriptionId: "sub_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      },
      ...overrides,
    });

    const alreadyClaimed = () =>
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
      });

    const mockCustomerWithCard = () =>
      mocks.customersRetrieve.mockResolvedValue({
        id: "cus_1",
        deleted: false,
        invoice_settings: { default_payment_method: "pm_1" },
        tax: { automatic_tax: "supported" },
      });

    const NO_SETUP_UPGRADE = {
      mode: "immediate",
      clientSecret: null,
      requiresAction: false,
      targetPlan: null,
    };

    test("claims the session before it changes the card or the plan, and keeps the claim", async () => {
      mockHobbySubscriptionForUpgrade();
      mockCustomerWithCard();
      mocks.checkoutSessionsRetrieve.mockResolvedValue(proSetupCheckout());

      const result = await applySetupCheckoutUpgrade({ organizationId: "org_1", checkoutSessionId: "cs_1" });

      expect(result).toMatchObject({ mode: "immediate", targetPlan: "pro" });
      expect(mocks.prismaOrganizationSetupCheckoutCreate).toHaveBeenCalledWith({
        data: { checkoutSessionId: "cs_1", organizationId: "org_1" },
      });
      expect(mocks.prismaOrganizationSetupCheckoutCreate.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.customersUpdate.mock.invocationCallOrder[0]
      );
      expect(mocks.prismaOrganizationSetupCheckoutDeleteMany).not.toHaveBeenCalled();
    });

    test("a session already claimed changes nothing", async () => {
      mockHobbySubscriptionForUpgrade();
      mocks.checkoutSessionsRetrieve.mockResolvedValue(proSetupCheckout());
      mocks.prismaOrganizationSetupCheckoutCreate.mockRejectedValueOnce(alreadyClaimed());

      const result = await applySetupCheckoutUpgrade({ organizationId: "org_1", checkoutSessionId: "cs_1" });

      expect(result).toEqual(NO_SETUP_UPGRADE);
      expect(mocks.customersUpdate).not.toHaveBeenCalled();
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
      expect(mocks.subscriptionsCreate).not.toHaveBeenCalled();
      expect(mocks.prismaOrganizationSetupCheckoutDeleteMany).not.toHaveBeenCalled();
    });

    test("a reload of a session waiting for 3DS shows the same 3DS step, without touching the card or the plan", async () => {
      mockHobbySubscriptionForUpgrade();
      mocks.checkoutSessionsRetrieve.mockResolvedValue(proSetupCheckout());
      mocks.prismaOrganizationSetupCheckoutCreate.mockRejectedValueOnce(alreadyClaimed());
      mocks.prismaOrganizationSetupCheckoutFindUnique.mockResolvedValue({
        organizationId: "org_1",
        pendingPaymentIntentId: "pi_1",
      });
      mocks.paymentIntentsRetrieve.mockResolvedValue({
        id: "pi_1",
        customer: "cus_1",
        status: "requires_action",
        client_secret: "pi_1_secret_abc",
      });

      const result = await applySetupCheckoutUpgrade({ organizationId: "org_1", checkoutSessionId: "cs_1" });

      expect(result).toEqual({
        mode: "immediate",
        clientSecret: "pi_1_secret_abc",
        requiresAction: true,
        targetPlan: "pro",
      });
      expect(mocks.paymentIntentsRetrieve).toHaveBeenCalledWith("pi_1");
      expect(mocks.customersUpdate).not.toHaveBeenCalled();
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
      expect(mocks.subscriptionsCreate).not.toHaveBeenCalled();
      expect(mocks.prismaOrganizationSetupCheckoutDeleteMany).not.toHaveBeenCalled();
    });

    test("a reload once its 3DS step is done changes nothing", async () => {
      mockHobbySubscriptionForUpgrade();
      mocks.checkoutSessionsRetrieve.mockResolvedValue(proSetupCheckout());
      mocks.prismaOrganizationSetupCheckoutCreate.mockRejectedValueOnce(alreadyClaimed());
      mocks.prismaOrganizationSetupCheckoutFindUnique.mockResolvedValue({
        organizationId: "org_1",
        pendingPaymentIntentId: "pi_1",
      });
      mocks.paymentIntentsRetrieve.mockResolvedValue({
        id: "pi_1",
        customer: "cus_1",
        status: "succeeded",
        client_secret: "pi_1_secret_abc",
      });

      const result = await applySetupCheckoutUpgrade({ organizationId: "org_1", checkoutSessionId: "cs_1" });

      expect(result).toEqual(NO_SETUP_UPGRADE);
      expect(mocks.customersUpdate).not.toHaveBeenCalled();
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    });

    test("a reload never hands out a payment that belongs to another customer", async () => {
      mockHobbySubscriptionForUpgrade();
      mocks.checkoutSessionsRetrieve.mockResolvedValue(proSetupCheckout());
      mocks.prismaOrganizationSetupCheckoutCreate.mockRejectedValueOnce(alreadyClaimed());
      mocks.prismaOrganizationSetupCheckoutFindUnique.mockResolvedValue({
        organizationId: "org_1",
        pendingPaymentIntentId: "pi_1",
      });
      mocks.paymentIntentsRetrieve.mockResolvedValue({
        id: "pi_1",
        customer: "cus_other",
        status: "requires_action",
        client_secret: "pi_1_secret_abc",
      });

      const result = await applySetupCheckoutUpgrade({ organizationId: "org_1", checkoutSessionId: "cs_1" });

      expect(result).toEqual(NO_SETUP_UPGRADE);
    });

    test("a retried session never replaces a default card saved after its own", async () => {
      mockHobbySubscriptionForUpgrade();
      const now = Math.floor(Date.now() / 1000);
      mocks.checkoutSessionsRetrieve.mockResolvedValue(
        proSetupCheckout({ setup_intent: { payment_method: { id: "pm_1", created: now - 600 } } })
      );
      mocks.customersRetrieve.mockResolvedValue({
        id: "cus_1",
        deleted: false,
        invoice_settings: { default_payment_method: { id: "pm_2", created: now - 60 } },
        tax: { automatic_tax: "supported" },
      });

      await applySetupCheckoutUpgrade({ organizationId: "org_1", checkoutSessionId: "cs_1" });

      expect(mocks.customersRetrieve).toHaveBeenCalledWith("cus_1", {
        expand: ["invoice_settings.default_payment_method"],
      });
      expect(mocks.customersUpdate).not.toHaveBeenCalledWith("cus_1", {
        invoice_settings: { default_payment_method: "pm_1" },
      });
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalledWith("sub_1", { default_payment_method: "pm_1" });
    });

    test("a retried session keeps a different default card saved in the same second as its own", async () => {
      mockHobbySubscriptionForUpgrade();
      const savedAt = Math.floor(Date.now() / 1000) - 60;
      mocks.checkoutSessionsRetrieve.mockResolvedValue(
        proSetupCheckout({ setup_intent: { payment_method: { id: "pm_1", created: savedAt } } })
      );
      mocks.customersRetrieve.mockResolvedValue({
        id: "cus_1",
        deleted: false,
        invoice_settings: { default_payment_method: { id: "pm_2", created: savedAt } },
        tax: { automatic_tax: "supported" },
      });

      await applySetupCheckoutUpgrade({ organizationId: "org_1", checkoutSessionId: "cs_1" });

      expect(mocks.customersUpdate.mock.calls.map(([, params]) => params)).not.toContainEqual(
        expect.objectContaining({
          invoice_settings: expect.objectContaining({ default_payment_method: "pm_1" }),
        })
      );
      expect(mocks.subscriptionsUpdate.mock.calls.map(([, params]) => params)).not.toContainEqual(
        expect.objectContaining({ default_payment_method: "pm_1" })
      );
    });

    test("a failed finalize gives the claim back, so a reload can retry", async () => {
      mockHobbySubscriptionForUpgrade();
      mocks.checkoutSessionsRetrieve.mockResolvedValue(proSetupCheckout());
      mocks.customersUpdate.mockRejectedValueOnce(new Error("Stripe is down"));

      await expect(
        applySetupCheckoutUpgrade({ organizationId: "org_1", checkoutSessionId: "cs_1" })
      ).rejects.toThrow("Stripe is down");
      expect(mocks.prismaOrganizationSetupCheckoutDeleteMany).toHaveBeenCalledWith({
        where: { checkoutSessionId: "cs_1", organizationId: "org_1" },
      });
    });

    test("a session whose card was saved more than an hour ago changes nothing", async () => {
      mockHobbySubscriptionForUpgrade();
      const twoHoursAgo = Math.floor(Date.now() / 1000) - 2 * 60 * 60;
      mocks.checkoutSessionsRetrieve.mockResolvedValue(
        proSetupCheckout({
          created: twoHoursAgo - 60,
          setup_intent: { payment_method: { id: "pm_1", created: twoHoursAgo } },
        })
      );

      const result = await applySetupCheckoutUpgrade({ organizationId: "org_1", checkoutSessionId: "cs_1" });

      expect(result).toEqual(NO_SETUP_UPGRADE);
      expect(mocks.prismaOrganizationSetupCheckoutCreate).not.toHaveBeenCalled();
      expect(mocks.customersUpdate).not.toHaveBeenCalled();
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    });

    test("a session opened long ago whose card was saved just now is finalized", async () => {
      mockHobbySubscriptionForUpgrade();
      mockCustomerWithCard();
      const now = Math.floor(Date.now() / 1000);
      mocks.checkoutSessionsRetrieve.mockResolvedValue(
        proSetupCheckout({
          created: now - 20 * 60 * 60,
          setup_intent: { payment_method: { id: "pm_1", created: now - 30 } },
        })
      );

      const result = await applySetupCheckoutUpgrade({ organizationId: "org_1", checkoutSessionId: "cs_1" });

      expect(result).toMatchObject({ mode: "immediate", targetPlan: "pro" });
      expect(mocks.customersUpdate).toHaveBeenCalledWith("cus_1", {
        invoice_settings: { default_payment_method: "pm_1" },
      });
    });

    test("a session for another Stripe customer is refused", async () => {
      mockHobbySubscriptionForUpgrade();
      mocks.checkoutSessionsRetrieve.mockResolvedValue(proSetupCheckout({ customer: "cus_other" }));

      await expect(
        applySetupCheckoutUpgrade({ organizationId: "org_1", checkoutSessionId: "cs_1" })
      ).rejects.toMatchObject({ name: "OperationNotAllowedError", message: "checkout_session_mismatch" });
      expect(mocks.prismaOrganizationSetupCheckoutCreate).not.toHaveBeenCalled();
      expect(mocks.customersUpdate).not.toHaveBeenCalled();
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    });
  });
});
