import { mocks } from "../../__mocks__/organization-billing-fixtures";
import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createProTrialSubscription } from "../../organization-billing";

describe("organization-billing", () => {
  describe("createProTrialSubscription", () => {
    beforeEach(() => {
      mocks.customersRetrieve.mockResolvedValue({
        id: "cus_1",
        deleted: false,
        email: "owner@example.com",
      });
    });

    // The trial length only reaches Stripe through `trial_end`, so assert on the Stripe call itself.
    describe("trial end", () => {
      const nowMs = Date.UTC(2026, 9, 23, 15, 41, 2);
      const nowUnix = Math.floor(nowMs / 1000);

      beforeEach(() => {
        vi.useFakeTimers({ now: nowMs, toFake: ["Date"] });
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      test("gives every organization a 7-day trial", async () => {
        await createProTrialSubscription("org_1", "cus_1");

        expect(mocks.subscriptionsCreate).toHaveBeenCalledWith(
          expect.objectContaining({
            customer: "cus_1",
            trial_end: nowUnix + 7 * 86_400,
            metadata: { organizationId: "org_1" },
          }),
          { idempotencyKey: "create-pro-trial-org_1" }
        );
      });

      // ENG-4035: a card on file must not turn the free trial into a paid invoice. The subscription
      // cancels at the exact second the trial ends (any gap is billed), so Stripe never invoices Pro.
      test("cancels the subscription at the exact trial end so expiry never bills Pro", async () => {
        await createProTrialSubscription("org_1", "cus_1");

        const [createArgs] = mocks.subscriptionsCreate.mock.calls[0];
        expect(createArgs).toMatchObject({
          trial_end: nowUnix + 7 * 86_400,
          cancel_at: nowUnix + 7 * 86_400,
          proration_behavior: "none",
          trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
        });
        expect(createArgs.trial_period_days).toBeUndefined();
      });
    });

    describe("a repeated call on the same idempotency key", () => {
      // No email means the trial-already-used check is skipped, so a second call reaches Stripe again,
      // now with a later trial_end on the same key — Stripe rejects it instead of replaying the first.
      const idempotencyConflict = () =>
        new Stripe.errors.StripeIdempotencyError({
          type: "idempotency_error",
          message:
            "Keys for idempotent requests can only be used with the same parameters they were first used with.",
        });

      beforeEach(() => {
        mocks.customersRetrieve.mockResolvedValue({ id: "cus_1", deleted: false, email: null });
        mocks.subscriptionsCreate.mockRejectedValueOnce(idempotencyConflict());
      });

      test("returns the trial the first call created", async () => {
        mocks.subscriptionsList.mockResolvedValue({
          data: [{ id: "sub_trial", status: "trialing", metadata: { organizationId: "org_1" } }],
        });

        await expect(createProTrialSubscription("org_1", "cus_1")).resolves.toBeUndefined();
        expect(mocks.subscriptionsList).toHaveBeenCalledWith(
          expect.objectContaining({ customer: "cus_1", status: "trialing" })
        );
      });

      test("still fails when no trial exists for the organization", async () => {
        mocks.subscriptionsList.mockResolvedValue({
          data: [{ id: "sub_other", status: "trialing", metadata: { organizationId: "org_2" } }],
        });

        await expect(createProTrialSubscription("org_1", "cus_1")).rejects.toBeInstanceOf(
          Stripe.errors.StripeIdempotencyError
        );
      });
    });

    test("does not create a trial subscription when the email already used a Pro trial", async () => {
      mocks.customersList.mockResolvedValue({ data: [{ id: "cus_old" }] });
      mocks.subscriptionsList.mockResolvedValue({
        data: [
          {
            trial_start: 1700000000,
            items: { data: [{ price: { product: "prod_pro" } }] },
          },
        ],
      });

      await expect(createProTrialSubscription("org_1", "cus_1")).rejects.toThrow("trial_already_used");
      expect(mocks.subscriptionsCreate).not.toHaveBeenCalled();
    });

    // Stripe refuses a second currency on a customer while a subscription in another one is live, so a
    // legacy Hobby billed in EUR can't get a USD trial next to it. Refuse before Stripe does.
    test("refuses the trial while a subscription in another currency is live", async () => {
      mocks.subscriptionsList.mockResolvedValue({
        data: [{ id: "sub_hobby_eur", status: "active", currency: "eur", metadata: {} }],
      });

      await expect(createProTrialSubscription("org_1", "cus_1")).rejects.toThrow("billing_currency_conflict");
      expect(mocks.subscriptionsCreate).not.toHaveBeenCalled();
    });

    test("ignores a canceled subscription in another currency", async () => {
      mocks.subscriptionsList.mockResolvedValue({
        data: [{ id: "sub_old_eur", status: "canceled", currency: "eur", metadata: {} }],
      });

      await createProTrialSubscription("org_1", "cus_1");
      expect(mocks.subscriptionsCreate).toHaveBeenCalled();
    });
  });
});
