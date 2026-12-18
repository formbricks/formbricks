import Stripe from "stripe";
import { beforeEach } from "vitest";
import { switchOrganizationToCloudPlan } from "../organization-billing";
import { mocks, recentSetupCheckout } from "./organization-billing-fixtures";

// ENG-3370: legacy plans are €0 EUR subscriptions; the catalog is USD-only. Stripe rejects a USD price
// on a EUR subscription ("The price specified only supports `usd`…") and a second currency beside an
// active one ("You cannot combine currencies…"), so moving off a legacy plan replaces the subscription.
const PRO_MONTHLY_ITEMS = [{ price: "price_pro_monthly", quantity: 1 }, { price: "price_pro_responses" }];

const legacySubscription = (overrides: Record<string, unknown> = {}) => ({
  id: "sub_legacy",
  status: "active",
  currency: "eur",
  created: 1700000000,
  billing_cycle_anchor: 1739923200,
  cancel_at_period_end: false,
  schedule: null,
  default_payment_method: "pm_legacy",
  items: {
    data: [
      {
        id: "si_legacy",
        current_period_end: 1742515200,
        price: {
          id: "price_legacy_free_eur",
          unit_amount: 0,
          metadata: {},
          product: { id: "prod_legacy", metadata: { formbricks_plan: "custom" }, active: true },
          recurring: { usage_type: "licensed", interval: "month" },
        },
      },
    ],
  },
  ...overrides,
});

const mockSubscription = (overrides: Record<string, unknown> = {}) => {
  mocks.subscriptionsList.mockResolvedValue({ data: [legacySubscription(overrides)] });
};

const stalePro = {
  id: "sub_stale_pro",
  status: "incomplete",
  currency: "usd",
  metadata: {
    organizationId: "org_1",
    targetPlan: "pro",
    targetInterval: "monthly",
    replacesSubscriptionId: "sub_legacy",
  },
  latest_invoice: "in_stale",
  items: {
    data: [
      {
        id: "si_stale_pro",
        current_period_end: 1742515200,
        price: {
          id: "price_pro_monthly",
          unit_amount: 8900,
          metadata: {
            formbricks_catalog: "Q4_26",
            formbricks_catalog_plan: "pro",
            formbricks_price_kind: "base",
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
};
// The state the abandoned Pro attempt leaves: legacy canceled, Hobby provisioned by the
// subscription.deleted webhook, and the unpaid Pro replacement.
const webhookHobby = {
  id: "sub_hobby",
  status: "active",
  currency: "usd",
  created: 1800000000,
  cancel_at_period_end: false,
  schedule: null,
  default_payment_method: null,
  metadata: { organizationId: "org_1" },
  items: {
    data: [
      {
        id: "si_hobby",
        current_period_end: 1742515200,
        price: {
          id: "price_hobby_monthly",
          unit_amount: 0,
          metadata: {
            formbricks_catalog: "Q4_26",
            formbricks_catalog_plan: "free",
            formbricks_price_kind: "base",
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
};

const listAfterAbandonedCheckout = (params: { status?: string }) =>
  Promise.resolve({
    data:
      params?.status === "incomplete"
        ? [stalePro]
        : [legacySubscription({ status: "canceled" }), stalePro, webhookHobby],
  });

const legacyCustomer = (overrides: Record<string, unknown> = {}) => ({
  id: "cus_1",
  deleted: false,
  balance: 0,
  discount: null,
  invoice_settings: { default_payment_method: null },
  tax: { automatic_tax: "supported" },
  ...overrides,
});

const setupCheckoutSession = {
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
};

const switchTo = (targetPlan: "free" | "pro", targetInterval: "monthly" | "yearly" = "monthly") =>
  switchOrganizationToCloudPlan({
    organizationId: "org_1",
    customerId: "cus_1",
    targetPlan,
    targetInterval,
  });

const stripeInvalidRequest = (message: string, code?: string) =>
  new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", message, code });

beforeEach(() => {
  mocks.getCloudPlanFromProduct.mockImplementation((product: { id?: string } | string) => {
    const productId = typeof product === "string" ? product : product.id;
    if (productId === "prod_legacy") return "custom";
    if (productId === "prod_hobby") return "free";
    if (productId === "prod_scale") return "scale";
    return "pro";
  });
  mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
    stripeCustomerId: "cus_1",
    limits: { workspaces: 3, monthly: { responses: 1500 } },
    usageCycleAnchor: new Date(),
    stripe: { subscriptionId: "sub_legacy", plan: "custom", interval: "monthly", hasPaymentMethod: true },
  });
  mocks.paymentMethodsRetrieve.mockImplementation((id: string) =>
    Promise.resolve({
      id,
      type: "card",
      card: { exp_month: 12, exp_year: new Date().getUTCFullYear() + 2 },
    })
  );
  mocks.customersRetrieve.mockResolvedValue(legacyCustomer());
  mocks.invoiceItemsList.mockResolvedValue({ data: [] });
  mocks.subscriptionSchedulesList.mockResolvedValue({ data: [] });
  mocks.quotesList.mockResolvedValue({ data: [] });
  mocks.invoicesList.mockResolvedValue({ data: [] });
  mocks.subscriptionsCancel.mockResolvedValue({ id: "sub_legacy", status: "canceled" });
  mocks.subscriptionsCreate.mockResolvedValue({
    id: "sub_new",
    status: "active",
    // Stripe returns a confirmation secret even for a paid invoice.
    latest_invoice: { id: "in_new", confirmation_secret: { client_secret: "pi_new_secret" } },
  });
  mockSubscription();
});

export {
  PRO_MONTHLY_ITEMS,
  legacySubscription,
  mockSubscription,
  listAfterAbandonedCheckout,
  legacyCustomer,
  setupCheckoutSession,
  switchTo,
  stripeInvalidRequest,
};
