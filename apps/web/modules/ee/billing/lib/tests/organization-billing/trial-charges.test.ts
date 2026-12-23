import { mocks } from "../../__mocks__/organization-billing-fixtures";
import { describe, expect, test } from "vitest";
import { previewImmediateUpgradeCharge, switchOrganizationToCloudPlan } from "../../organization-billing";

describe("organization-billing", () => {
  // Shared fixture: a card-backed Pro trial with `remaining` days left on the trial.
  const setupCardBackedProTrial = (remainingDays: number) => {
    const trialEnd = Math.floor(Date.now() / 1000) + remainingDays * 86_400;
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_trial",
          status: "trialing",
          automatic_tax: { enabled: true },
          currency: "usd",
          billing_cycle_anchor: trialEnd,
          cancel_at_period_end: false,
          default_payment_method: "pm_sub",
          trial_end: trialEnd,
          schedule: null,
          items: {
            data: [
              {
                id: "si_pro_base",
                current_period_end: trialEnd,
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
    mocks.invoicesCreatePreview.mockResolvedValue({ amount_due: 8900, currency: "usd" });
  };

  test("switchOrganizationToCloudPlan bills the FULL price when a card-backed Pro trial converts to Pro", async () => {
    setupCardBackedProTrial(14);

    const result = await switchOrganizationToCloudPlan({
      organizationId: "org_1",
      customerId: "cus_1",
      targetPlan: "pro",
      targetInterval: "monthly",
    });

    expect(result.mode).toBe("immediate");
    // Single update: ends the trial, drops the trial's cancel_at Hobby fallback, and charges the full
    // plan price synchronously; no credits, coupons, or balance mutations ride along.
    expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(
      "sub_trial",
      expect.objectContaining({
        trial_end: "now",
        cancel_at: "",
        proration_behavior: "always_invoice",
        payment_behavior: "error_if_incomplete",
      })
    );
    const conversionCall = mocks.subscriptionsUpdate.mock.calls.find(
      ([id, args]) => id === "sub_trial" && args.trial_end === "now"
    );
    const [, updateArgs] = conversionCall!;
    expect(updateArgs.discounts).toBeUndefined();
  });

  test("a declined conversion charge propagates and leaves the trial intact", async () => {
    setupCardBackedProTrial(14);
    mocks.subscriptionsUpdate.mockRejectedValueOnce(new Error("card_declined"));

    await expect(
      switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      })
    ).rejects.toThrow("card_declined");

    // error_if_incomplete rolls the whole update back server-side; exactly one conversion attempt,
    // no follow-up mutations to clean anything up.
    const conversionUpdates = mocks.subscriptionsUpdate.mock.calls.filter(
      ([id, args]) => id === "sub_trial" && args.trial_end === "now"
    );
    expect(conversionUpdates).toHaveLength(1);
    // Nothing outside the rolled-back conversion cleared cancel_at (sending cancel_at_period_end false
    // clears it too), so the trial still ends on Hobby instead of a paid invoice.
    const fallbackClears = mocks.subscriptionsUpdate.mock.calls.filter(
      ([id, args]) =>
        id === "sub_trial" &&
        args.trial_end !== "now" &&
        ("cancel_at" in args || "cancel_at_period_end" in args)
    );
    expect(fallbackClears).toHaveLength(0);
  });

  // The page can only name what the refusal carries (ENG-2170): a raw Stripe error reaches it as a
  // generic failure, so the card-level reason has to become the refusal's code.
  test.each([
    [{ code: "card_declined", decline_code: "generic_decline" }, "card_declined"],
    [{ code: "card_declined", decline_code: "insufficient_funds" }, "card_insufficient_funds"],
    [{ code: "expired_card" }, "card_expired"],
    [{ code: "card_declined", decline_code: "authentication_required" }, "card_authentication_required"],
  ])("a conversion charge Stripe refuses with %o is refused as %s", async (stripeFields, reason) => {
    setupCardBackedProTrial(14);
    mocks.subscriptionsUpdate.mockImplementation((_id: string, args: Record<string, unknown>) => {
      if (args.trial_end === "now") {
        return Promise.reject(
          Object.assign(new Error("Your card was declined."), {
            type: "StripeCardError",
            ...stripeFields,
          })
        );
      }
      return Promise.resolve({});
    });

    await expect(
      switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      })
    ).rejects.toMatchObject({ name: "OperationNotAllowedError", message: reason });
  });

  test("previewImmediateUpgradeCharge quotes Stripe's full invoice total for a trial conversion", async () => {
    setupCardBackedProTrial(14);
    // Stripe's preview is authoritative: full plan price + tax ($89 + $16.91 VAT), exactly what the
    // card is charged at conversion.
    mocks.invoicesCreatePreview.mockResolvedValue({ amount_due: 10_591, currency: "usd" });

    const preview = await previewImmediateUpgradeCharge({
      organizationId: "org_1",
      customerId: "cus_1",
      targetPlan: "pro",
      targetInterval: "monthly",
    });

    expect(preview).toEqual({ amountDue: 10_591, currency: "usd" });
  });

  test("previewImmediateUpgradeCharge returns null when Stripe cannot preview the invoice", async () => {
    setupCardBackedProTrial(14);
    // A preview can fail on usage-based line items; the modal falls back to amount-less copy rather
    // than showing a fabricated number.
    mocks.invoicesCreatePreview.mockRejectedValue(new Error("cannot preview metered price"));

    const preview = await previewImmediateUpgradeCharge({
      organizationId: "org_1",
      customerId: "cus_1",
      targetPlan: "pro",
      targetInterval: "monthly",
    });

    expect(preview).toBeNull();
  });

  test("previewImmediateUpgradeCharge does NOT send trial_end for a non-trialing upgrade", async () => {
    // trial_end re-anchors the billing cycle, so sending it here would preview a full fresh period
    // while the real update (which sends no trial_end) charges a mid-cycle proration — over-stating
    // the amount on every ordinary paid upgrade.
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_active",
          status: "active",
          currency: "usd",
          billing_cycle_anchor: 1_739_923_200,
          cancel_at_period_end: false,
          schedule: null,
          items: {
            data: [
              {
                id: "si_pro_base",
                current_period_end: 1_742_515_200,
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
    mocks.invoicesCreatePreview.mockResolvedValue({ amount_due: 4500, currency: "usd" });

    const preview = await previewImmediateUpgradeCharge({
      organizationId: "org_1",
      customerId: "cus_1",
      targetPlan: "pro",
      targetInterval: "monthly",
    });

    expect(preview).toEqual({
      amountDue: 4500,
      currency: "usd",
    });
    const [previewArgs] = mocks.invoicesCreatePreview.mock.calls[0];
    expect(previewArgs.subscription_details).not.toHaveProperty("trial_end");
  });

  test("previewImmediateUpgradeCharge sends trial_end for a trialing subscription (the cycle really does reset)", async () => {
    setupCardBackedProTrial(14);

    await previewImmediateUpgradeCharge({
      organizationId: "org_1",
      customerId: "cus_1",
      targetPlan: "pro",
      targetInterval: "monthly",
    });

    const [previewArgs] = mocks.invoicesCreatePreview.mock.calls[0];
    expect(previewArgs.subscription_details).toMatchObject({ trial_end: "now", cancel_at: "" });
  });
});
