import { mocks, recentSetupCheckout } from "../../__mocks__/organization-billing-fixtures";
import {
  PRO_MONTHLY_ITEMS,
  listAfterAbandonedCheckout,
  setupCheckoutSession,
  stripeInvalidRequest,
  switchTo,
} from "../../__mocks__/organization-billing-legacy-eur";
import { describe, expect, test } from "vitest";
import { applySetupCheckoutUpgrade } from "../../organization-billing";

describe("organization-billing", () => {
  describe("legacy EUR subscriptions", () => {
    test("the no-card setup checkout cancels the legacy plan only once the card is saved, then replaces it", async () => {
      mocks.checkoutSessionsRetrieve.mockResolvedValue({
        ...recentSetupCheckout(),
        mode: "setup",
        status: "complete",
        customer: "cus_1",
        setup_intent: { payment_method: "pm_1" },
        metadata: {
          organizationId: "org_1",
          subscriptionId: "sub_legacy",
          targetPlan: "pro",
          targetInterval: "monthly",
        },
      });

      const result = await applySetupCheckoutUpgrade({ organizationId: "org_1", checkoutSessionId: "cs_1" });

      expect(result).toMatchObject({ mode: "immediate", targetPlan: "pro" });
      // The card is attached while the legacy subscription is still active; no USD items are swapped in.
      expect(mocks.subscriptionsUpdate).toHaveBeenCalledTimes(1);
      expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith("sub_legacy", {
        default_payment_method: "pm_1",
      });
      expect(mocks.customersUpdate.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.subscriptionsCancel.mock.invocationCallOrder[0]
      );
      expect(mocks.subscriptionsCreate).toHaveBeenCalledWith(
        expect.objectContaining({ customer: "cus_1", items: PRO_MONTHLY_ITEMS }),
        expect.anything()
      );
    });

    test("a repeated finalize of the same setup checkout no-ops on the already-replaced subscription", async () => {
      mocks.checkoutSessionsRetrieve.mockResolvedValue({
        ...recentSetupCheckout(),
        mode: "setup",
        status: "complete",
        customer: "cus_1",
        setup_intent: { payment_method: "pm_1" },
        metadata: {
          organizationId: "org_1",
          subscriptionId: "sub_legacy",
          targetPlan: "pro",
          targetInterval: "monthly",
        },
      });
      mocks.subscriptionsUpdate.mockRejectedValue(
        stripeInvalidRequest(
          "A canceled subscription can only update its cancellation_details and metadata.",
          "invalid_canceled_subscription_fields"
        )
      );
      // The first finalize already replaced the legacy subscription with this USD Pro one.
      mocks.subscriptionsList.mockResolvedValue({
        data: [
          {
            id: "sub_new",
            status: "active",
            currency: "usd",
            created: 1800000000,
            cancel_at_period_end: false,
            schedule: null,
            default_payment_method: "pm_1",
            items: {
              data: [
                {
                  id: "si_pro_base",
                  current_period_end: 1742515200,
                  price: {
                    id: "price_pro_monthly",
                    unit_amount: 8900,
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

      const result = await applySetupCheckoutUpgrade({ organizationId: "org_1", checkoutSessionId: "cs_1" });

      expect(result).toMatchObject({ mode: "immediate", requiresAction: false, targetPlan: "pro" });
      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
      expect(mocks.subscriptionsCreate).not.toHaveBeenCalled();
    });

    test("a reload while SCA is pending returns the incomplete replacement instead of upgrading Hobby", async () => {
      mocks.checkoutSessionsRetrieve.mockResolvedValue(setupCheckoutSession);
      mocks.subscriptionsUpdate.mockRejectedValue(
        stripeInvalidRequest(
          "A canceled subscription can only update its cancellation_details and metadata.",
          "invalid_canceled_subscription_fields"
        )
      );
      // The first finalize canceled the legacy plan and left an incomplete Pro; the deletion webhook
      // then provisioned Hobby.
      mocks.subscriptionsList.mockResolvedValue({
        data: [
          {
            id: "sub_new",
            status: "incomplete",
            currency: "usd",
            metadata: {
              organizationId: "org_1",
              targetPlan: "pro",
              targetInterval: "monthly",
              replacesSubscriptionId: "sub_legacy",
            },
            latest_invoice: "in_new",
          },
          { id: "sub_hobby", status: "active", currency: "usd", metadata: { organizationId: "org_1" } },
        ],
      });
      mocks.invoicesRetrieve.mockResolvedValue({
        id: "in_new",
        confirmation_secret: { client_secret: "pi_new_secret_abc" },
      });

      const result = await applySetupCheckoutUpgrade({ organizationId: "org_1", checkoutSessionId: "cs_1" });

      expect(result).toEqual({
        mode: "immediate",
        clientSecret: "pi_new_secret_abc",
        requiresAction: true,
        targetPlan: "pro",
      });
      // The claim stays while 3DS is pending and remembers the payment, so a reload shows the same 3DS
      // step instead of finalizing the session again.
      expect(mocks.prismaOrganizationSetupCheckoutUpdate).toHaveBeenCalledWith({
        where: { checkoutSessionId: "cs_1" },
        data: { pendingPaymentIntentId: "pi_new" },
      });
      expect(mocks.prismaOrganizationSetupCheckoutDeleteMany).not.toHaveBeenCalled();
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalledWith("sub_hobby", expect.anything());
      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
      expect(mocks.subscriptionsCreate).not.toHaveBeenCalled();
    });

    test("a pending replacement for another plan is canceled, not handed to this checkout", async () => {
      mocks.checkoutSessionsRetrieve.mockResolvedValue({
        ...setupCheckoutSession,
        metadata: { ...setupCheckoutSession.metadata, targetInterval: "yearly" },
      });
      mocks.subscriptionsList.mockImplementation(listAfterAbandonedCheckout);
      mocks.subscriptionsUpdate.mockImplementation((id: string) => {
        if (id === "sub_legacy") {
          return Promise.reject(
            stripeInvalidRequest(
              "A canceled subscription can only update its cancellation_details and metadata.",
              "invalid_canceled_subscription_fields"
            )
          );
        }
        return Promise.resolve({ id, status: "active", latest_invoice: "in_pro_yearly" });
      });
      mocks.invoicesRetrieve.mockResolvedValue({ id: "in_pro_yearly", confirmation_secret: null });

      const result = await applySetupCheckoutUpgrade({ organizationId: "org_1", checkoutSessionId: "cs_1" });

      // The stale Pro monthly invoice is voided, and the org's one live subscription (Free) moves to
      // Pro yearly.
      expect(mocks.subscriptionsCancel).toHaveBeenCalledWith("sub_stale_pro");
      expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(
        "sub_hobby",
        expect.objectContaining({
          items: expect.arrayContaining([
            { id: "si_hobby", deleted: true },
            expect.objectContaining({ price: "price_pro_yearly" }),
          ]),
        })
      );
      expect(mocks.subscriptionsCreate).not.toHaveBeenCalled();
      expect(result).toEqual({
        mode: "immediate",
        clientSecret: null,
        requiresAction: false,
        targetPlan: "pro",
      });
    });

    describe("a card-on-file retry after abandoned 3D Secure", () => {
      const mockAbandonedState = () => {
        mocks.subscriptionsList.mockImplementation(listAfterAbandonedCheckout);
        mocks.invoicesRetrieve.mockResolvedValue({
          id: "in_stale",
          confirmation_secret: { client_secret: "pi_stale_secret" },
        });
      };

      test("the same plan returns the pending replacement's confirmation instead of upgrading Hobby", async () => {
        mockAbandonedState();

        const result = await switchTo("pro");

        expect(result).toEqual({
          mode: "immediate",
          pendingChange: null,
          clientSecret: "pi_stale_secret",
          requiresAction: true,
        });
        expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
        expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
      });

      test("another plan cancels the pending replacement and switches the live Free", async () => {
        mockAbandonedState();
        mocks.subscriptionsUpdate.mockResolvedValue({
          id: "sub_hobby",
          status: "active",
          latest_invoice: null,
        });

        const result = await switchTo("pro", "yearly");

        expect(mocks.subscriptionsCancel).toHaveBeenCalledWith("sub_stale_pro");
        expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(
          "sub_hobby",
          expect.objectContaining({
            items: expect.arrayContaining([expect.objectContaining({ price: "price_pro_yearly" })]),
          })
        );
        expect(mocks.subscriptionsCreate).not.toHaveBeenCalled();
        expect(result).toMatchObject({ mode: "immediate", clientSecret: null, requiresAction: false });
      });
    });
  });
});
