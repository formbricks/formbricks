import { mocks } from "../../__mocks__/organization-billing-fixtures";
import {
  PRO_MONTHLY_ITEMS,
  legacyCustomer,
  legacySubscription,
  mockSubscription,
  stripeInvalidRequest,
  switchTo,
} from "../../__mocks__/organization-billing-legacy-eur";
import { describe, expect, test } from "vitest";
import { previewImmediateUpgradeCharge } from "../../organization-billing";

describe("organization-billing", () => {
  describe("legacy EUR subscriptions", () => {
    test("a failed tax lookup leaves the EUR subscription active", async () => {
      mocks.customersRetrieve.mockImplementation((_id: string, params?: { expand?: string[] }) => {
        if (params?.expand?.includes("tax")) return Promise.reject(new Error("Stripe unavailable"));
        return Promise.resolve(legacyCustomer());
      });

      await expect(switchTo("pro")).rejects.toThrow("Stripe unavailable");

      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
      expect(mocks.subscriptionsCreate).not.toHaveBeenCalled();
    });

    test("an unresolved tax location is refused before the legacy plan is canceled", async () => {
      mocks.customersRetrieve.mockResolvedValue(
        legacyCustomer({ tax: { automatic_tax: "unrecognized_location" } })
      );

      await expect(switchTo("pro")).rejects.toThrow("tax_location_required");

      expect(mocks.subscriptionSchedulesRelease).not.toHaveBeenCalled();
      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
      expect(mocks.subscriptionsCreate).not.toHaveBeenCalled();
    });

    test("an upgrade to Pro cancels the EUR subscription and creates a USD one instead of swapping its items", async () => {
      const result = await switchTo("pro");

      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
      expect(mocks.subscriptionsCancel).toHaveBeenCalledWith("sub_legacy", {
        invoice_now: false,
        prorate: false,
      });
      expect(mocks.subscriptionsCreate).toHaveBeenCalledWith(
        {
          customer: "cus_1",
          items: PRO_MONTHLY_ITEMS,
          automatic_tax: { enabled: true },
          default_payment_method: "pm_legacy",
          payment_behavior: "allow_incomplete",
          metadata: {
            organizationId: "org_1",
            targetPlan: "pro",
            targetInterval: "monthly",
            replacesSubscriptionId: "sub_legacy",
          },
          expand: ["latest_invoice.confirmation_secret"],
        },
        { idempotencyKey: "replace-subscription-org_1-sub_legacy" }
      );
      // Stripe refuses the USD subscription while the EUR one is active, so the cancel must come first.
      expect(mocks.subscriptionsCancel.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.subscriptionsCreate.mock.invocationCallOrder[0]
      );
      expect(result).toEqual({
        mode: "immediate",
        pendingChange: null,
        clientSecret: null,
        requiresAction: false,
      });
    });

    test("a paid subscription in another currency is refused instead of canceled", async () => {
      mockSubscription({
        items: {
          data: [
            {
              id: "si_paid_eur",
              current_period_end: 1742515200,
              price: {
                id: "price_paid_eur",
                unit_amount: 2900,
                metadata: {},
                product: { id: "prod_legacy", metadata: { formbricks_plan: "custom" }, active: true },
                recurring: { usage_type: "licensed", interval: "month" },
              },
            },
          ],
        },
      });

      await expect(switchTo("pro")).rejects.toMatchObject({
        name: "OperationNotAllowedError",
        message: "billing_currency_conflict",
      });
      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
      expect(mocks.subscriptionsCreate).not.toHaveBeenCalled();
    });

    test("a saved non-card payment method is refused before the legacy plan is canceled", async () => {
      mocks.paymentMethodsRetrieve.mockResolvedValue({ id: "pm_legacy", type: "sepa_debit" });

      await expect(switchTo("pro")).rejects.toMatchObject({
        name: "OperationNotAllowedError",
        message: "card_payment_method_required",
      });
      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
    });

    test("an expired card is refused before the legacy plan is canceled", async () => {
      mocks.paymentMethodsRetrieve.mockResolvedValue({
        id: "pm_legacy",
        type: "card",
        card: { exp_month: 1, exp_year: 2020 },
      });

      await expect(switchTo("pro")).rejects.toThrow("payment_method_required");
      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
    });

    // Stripe refuses a second currency while any of these exist in the first one, so the create would
    // fail after the cancel and leave the org with no subscription.
    test.each([
      [
        "an amount-off discount",
        () =>
          mocks.customersRetrieve.mockResolvedValue(
            legacyCustomer({ discount: { source: { coupon: { currency: "eur" } } } })
          ),
      ],
      [
        "a customer balance",
        () => mocks.customersRetrieve.mockResolvedValue(legacyCustomer({ balance: -500 })),
      ],
      [
        "a pending invoice item",
        () => mocks.invoiceItemsList.mockResolvedValue({ data: [{ id: "ii_1", currency: "eur" }] }),
      ],
      [
        "an open quote",
        () => mocks.quotesList.mockResolvedValue({ data: [{ id: "qt_1", currency: "eur" }] }),
      ],
      [
        "a draft invoice",
        () => mocks.invoicesList.mockResolvedValue({ data: [{ id: "in_1", currency: "eur" }] }),
      ],
    ])("%s in the legacy currency is refused before the legacy plan is canceled", async (_, arrange) => {
      arrange();

      await expect(switchTo("pro")).rejects.toMatchObject({
        name: "OperationNotAllowedError",
        message: "billing_currency_conflict",
      });
      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
      expect(mocks.subscriptionsCreate).not.toHaveBeenCalled();
    });

    test("an unread page of invoice items fails closed before the legacy plan is canceled", async () => {
      mocks.invoiceItemsList.mockResolvedValue({ data: [], has_more: true });

      await expect(switchTo("pro")).rejects.toMatchObject({ message: "billing_currency_conflict" });
      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
    });

    test("another live subscription in the legacy currency is refused before the legacy plan is canceled", async () => {
      mocks.subscriptionsList.mockResolvedValue({
        data: [legacySubscription(), legacySubscription({ id: "sub_eur_addon" })],
      });

      await expect(switchTo("pro")).rejects.toMatchObject({ message: "billing_currency_conflict" });
      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
    });

    test("a not-started schedule in the legacy currency is refused before the legacy plan is canceled", async () => {
      mocks.subscriptionSchedulesList.mockResolvedValue({
        data: [{ id: "sub_sched_future", status: "not_started", phases: [{ currency: "eur" }] }],
      });

      await expect(switchTo("pro")).rejects.toMatchObject({ message: "billing_currency_conflict" });
      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
    });

    test("a percent-off discount has no currency and does not block the replacement", async () => {
      mocks.customersRetrieve.mockResolvedValue(
        legacyCustomer({ discount: { source: { coupon: { currency: null, percent_off: 20 } } } })
      );

      await switchTo("pro");

      expect(mocks.subscriptionsCreate).toHaveBeenCalled();
    });

    test("an upgrade without any card on file keeps the legacy subscription untouched", async () => {
      mockSubscription({ default_payment_method: null });

      await expect(switchTo("pro")).rejects.toThrow("payment_method_required");
      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
      expect(mocks.subscriptionsCreate).not.toHaveBeenCalled();
    });

    test("a card saved only as the customer default passes, and Stripe is left to charge it", async () => {
      mockSubscription({ default_payment_method: null });
      mocks.customersRetrieve.mockResolvedValue(
        legacyCustomer({ invoice_settings: { default_payment_method: "pm_customer" } })
      );

      await switchTo("pro");

      expect(mocks.paymentMethodsRetrieve).toHaveBeenCalledWith("pm_customer");
      expect(mocks.subscriptionsCreate.mock.calls[0][0]).not.toHaveProperty("default_payment_method");
    });

    test("an upgrade whose first invoice needs SCA returns the client secret to confirm on-session", async () => {
      mocks.subscriptionsCreate.mockResolvedValue({
        id: "sub_new",
        status: "incomplete",
        latest_invoice: { id: "in_new", confirmation_secret: { client_secret: "pi_new_secret" } },
      });

      const result = await switchTo("pro");

      expect(result).toMatchObject({ clientSecret: "pi_new_secret", requiresAction: true });
      expect(mocks.loggerWarn).toHaveBeenCalled();
    });

    test("an incomplete replacement with an unexpanded invoice fetches its client secret", async () => {
      mocks.subscriptionsCreate.mockResolvedValue({
        id: "sub_new",
        status: "incomplete",
        latest_invoice: "in_new",
      });
      mocks.invoicesRetrieve.mockResolvedValue({
        id: "in_new",
        confirmation_secret: { client_secret: "pi_new_secret" },
      });

      const result = await switchTo("pro");

      expect(mocks.invoicesRetrieve).toHaveBeenCalledWith("in_new", { expand: ["confirmation_secret"] });
      expect(result).toMatchObject({ clientSecret: "pi_new_secret", requiresAction: true });
    });

    test("an incomplete replacement with nothing to confirm is not reported as applied", async () => {
      mocks.subscriptionsCreate.mockResolvedValue({
        id: "sub_new",
        status: "incomplete",
        latest_invoice: { id: "in_new", confirmation_secret: null },
      });

      await expect(switchTo("pro")).rejects.toMatchObject({
        name: "OperationNotAllowedError",
        message: "card_authentication_required",
      });
    });

    test("a failed create after the cancel is logged and rethrown", async () => {
      const failure = new Error("stripe is down");
      mocks.subscriptionsCreate.mockRejectedValue(failure);

      await expect(switchTo("pro")).rejects.toBe(failure);
      expect(mocks.subscriptionsCancel).toHaveBeenCalled();
      expect(mocks.loggerError).toHaveBeenCalledWith(
        {
          errName: "Error",
          errStack: expect.any(String),
          organizationId: "org_1",
          canceledSubscriptionId: "sub_legacy",
          targetPlan: "pro",
        },
        "Legacy subscription canceled but replacement failed"
      );
    });

    test("a replacement Stripe refuses with a card error is refused with the card's reason", async () => {
      mocks.subscriptionsCreate.mockRejectedValue(
        Object.assign(new Error("Your card was declined."), {
          type: "StripeCardError",
          code: "card_declined",
          decline_code: "generic_decline",
        })
      );

      await expect(switchTo("pro")).rejects.toMatchObject({
        name: "OperationNotAllowedError",
        message: "card_declined",
      });
    });

    test("a Stripe currency clash on the new subscription becomes an expected error", async () => {
      mocks.subscriptionsCreate.mockRejectedValue(
        stripeInvalidRequest(
          "You cannot combine currencies on a single customer. This customer has an active subscription, subscription schedule, discount, quote, or invoice item with currency eur."
        )
      );

      await expect(switchTo("pro")).rejects.toMatchObject({
        name: "OperationNotAllowedError",
        message: "billing_currency_conflict",
      });
    });

    test("the upgrade preview returns null (amount-less copy) without asking Stripe to price it", async () => {
      const preview = await previewImmediateUpgradeCharge({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      });

      expect(preview).toBeNull();
      expect(mocks.invoicesCreatePreview).not.toHaveBeenCalled();
    });

    test("returning to Hobby cancels the EUR subscription and lets reconcile create the one USD Hobby", async () => {
      // resolveCurrentSubscription sees the legacy plan; reconcile then sees it canceled.
      let legacyCanceled = false;
      mocks.subscriptionsCancel.mockImplementation((id: string) => {
        legacyCanceled = true;
        return Promise.resolve({ id, status: "canceled" });
      });
      mocks.subscriptionsList.mockImplementation((params: { status?: string }) => {
        if (params?.status === "incomplete") return Promise.resolve({ data: [] });
        return Promise.resolve({
          data: [
            legacyCanceled
              ? legacySubscription({ status: "canceled" })
              : legacySubscription({ default_payment_method: null, schedule: "sched_legacy" }),
          ],
        });
      });

      const result = await switchTo("free");

      expect(result).toMatchObject({ mode: "immediate", pendingChange: null });
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
      expect(mocks.paymentMethodsRetrieve).not.toHaveBeenCalled();
      expect(mocks.subscriptionSchedulesRelease).toHaveBeenCalledWith("sched_legacy", {
        preserve_cancel_date: false,
      });
      expect(mocks.subscriptionSchedulesRelease.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.subscriptionsCancel.mock.invocationCallOrder[0]
      );
      // The same idempotency key the subscription.deleted webhook's reconcile uses, so a race between
      // the two can only ever create one Hobby subscription.
      expect(mocks.subscriptionsCreate).toHaveBeenCalledTimes(1);
      expect(mocks.subscriptionsCreate).toHaveBeenCalledWith(
        {
          customer: "cus_1",
          items: [{ price: "price_hobby_monthly", quantity: 1 }],
          metadata: { organizationId: "org_1" },
        },
        { idempotencyKey: "ensure-hobby-subscription-org_1-1" }
      );
    });

    test("a USD subscription still upgrades by swapping its items in place", async () => {
      mockSubscription({
        id: "sub_usd",
        currency: "usd",
        items: {
          data: [
            {
              id: "si_free_base",
              current_period_end: 1742515200,
              price: {
                id: "price_hobby_monthly",
                unit_amount: 0,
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
      });

      await switchTo("pro");

      expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(
        "sub_usd",
        expect.objectContaining({
          items: [
            { id: "si_free_base", deleted: true },
            { price: "price_pro_monthly", quantity: 1 },
            { price: "price_pro_responses" },
          ],
          payment_behavior: "pending_if_incomplete",
        })
      );
      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
      expect(mocks.subscriptionsCreate).not.toHaveBeenCalled();
    });
  });
});
