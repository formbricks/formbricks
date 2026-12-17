import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { changeExtraWorkspaces } from "./extra-workspaces";
import {
  addOptimisticBillingFeature,
  applySetupCheckoutUpgrade,
  createPaidPlanCheckoutSession,
  createProTrialSubscription,
  ensureCloudStripeSetupForOrganization,
  ensureStripeCustomerForOrganization,
  findOrganizationIdByStripeCustomerId,
  getOrganizationBillingWithReadThroughSync,
  previewImmediateUpgradeCharge,
  reconcileCloudStripeSubscriptionsForOrganization,
  setOrganizationPaymentAttemptError,
  switchOrganizationToCloudPlan,
  syncOrganizationBillingFromStripe,
  syncOrganizationBillingFromStripeExclusively,
  undoPendingOrganizationPlanChange,
} from "./organization-billing";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  isCloud: true,
  getBillingCacheKey: vi.fn(),
  getBillingSyncLockKey: vi.fn(),
  getCustomCacheKey: vi.fn(),
  prismaOrganizationFindUnique: vi.fn(),
  prismaOrganizationBillingFindUnique: vi.fn(),
  prismaOrganizationBillingCreate: vi.fn(),
  prismaOrganizationBillingUpsert: vi.fn(),
  prismaOrganizationBillingUpdate: vi.fn(),
  prismaOrganizationSetupCheckoutCreate: vi.fn(),
  prismaOrganizationSetupCheckoutDeleteMany: vi.fn(),
  prismaOrganizationSetupCheckoutFindUnique: vi.fn(),
  prismaOrganizationSetupCheckoutUpdate: vi.fn(),
  cacheWithCache: vi.fn(),
  cacheWithCacheNullable: vi.fn(),
  cacheDel: vi.fn(),
  cacheTryLock: vi.fn(),
  cacheRunRedisOperation: vi.fn(),
  loggerWarn: vi.fn(),
  getCloudPlanFromProduct: vi.fn(),
  customersCreate: vi.fn(),
  checkoutSessionsCreate: vi.fn(),
  checkoutSessionsRetrieve: vi.fn(),
  invoicesRetrieve: vi.fn(),
  paymentMethodsRetrieve: vi.fn(),
  paymentIntentsRetrieve: vi.fn(),
  invoicesCreatePreview: vi.fn(),
  invoicesList: vi.fn(),
  invoiceItemsList: vi.fn(),
  quotesList: vi.fn(),
  productsList: vi.fn(),
  productsRetrieve: vi.fn(),
  subscriptionsList: vi.fn(),
  subscriptionsCreate: vi.fn(),
  subscriptionsCancel: vi.fn(),
  subscriptionsUpdate: vi.fn(),
  subscriptionSchedulesCreate: vi.fn(),
  subscriptionSchedulesRetrieve: vi.fn(),
  subscriptionSchedulesUpdate: vi.fn(),
  subscriptionSchedulesRelease: vi.fn(),
  subscriptionSchedulesList: vi.fn(),
  pricesList: vi.fn(),
  pricesRetrieve: vi.fn(),
  entitlementsList: vi.fn(),
  customersList: vi.fn(),
  customersRetrieve: vi.fn(),
  customersUpdate: vi.fn(),
  prismaMembershipFindFirst: vi.fn(),
  loggerInfo: vi.fn(),
  loggerError: vi.fn(),
  capturePostHogEvent: vi.fn(),
  groupIdentifyPostHog: vi.fn(),
}));

vi.mock("@/lib/constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/constants")>();
  return {
    ...actual,
    get IS_FORMBRICKS_CLOUD() {
      return mocks.isCloud;
    },
  };
});

vi.mock("@formbricks/cache", async (importOriginal) => ({
  ErrorCode: (await importOriginal<typeof import("@formbricks/cache")>()).ErrorCode,
  createCacheKey: {
    organization: {
      billing: mocks.getBillingCacheKey,
      billingSyncLock: mocks.getBillingSyncLockKey,
    },
    custom: mocks.getCustomCacheKey,
  },
}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    organization: {
      findUnique: mocks.prismaOrganizationFindUnique,
    },
    organizationBilling: {
      findUnique: mocks.prismaOrganizationBillingFindUnique,
      create: mocks.prismaOrganizationBillingCreate,
      upsert: mocks.prismaOrganizationBillingUpsert,
      update: mocks.prismaOrganizationBillingUpdate,
    },
    organizationSetupCheckout: {
      create: mocks.prismaOrganizationSetupCheckoutCreate,
      deleteMany: mocks.prismaOrganizationSetupCheckoutDeleteMany,
      findUnique: mocks.prismaOrganizationSetupCheckoutFindUnique,
      update: mocks.prismaOrganizationSetupCheckoutUpdate,
    },
    membership: {
      findFirst: mocks.prismaMembershipFindFirst,
    },
  },
}));

vi.mock("@/lib/cache", () => ({
  cache: {
    withCache: mocks.cacheWithCache,
    withCacheNullable: mocks.cacheWithCacheNullable,
    del: mocks.cacheDel,
    tryLock: mocks.cacheTryLock,
    runRedisOperation: mocks.cacheRunRedisOperation,
  },
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    warn: mocks.loggerWarn,
    info: mocks.loggerInfo,
    error: mocks.loggerError,
  },
}));

vi.mock("@/lib/posthog", () => ({
  capturePostHogEvent: mocks.capturePostHogEvent,
  groupIdentifyPostHog: mocks.groupIdentifyPostHog,
}));

vi.mock("./stripe-plan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./stripe-plan")>();
  return {
    ...actual,
    getCloudPlanFromProduct: mocks.getCloudPlanFromProduct,
    // Tests set the plan through getCloudPlanFromProduct; a product tagged only with the legacy
    // `formbricks_plan` is a legacy plan, anything else of Free or Pro is on the current catalog.
    getCloudPlanIdentityFromProduct: (product: unknown) => {
      const plan = mocks.getCloudPlanFromProduct(product);
      const metadata = (product as { metadata?: Record<string, string> } | null)?.metadata;
      const isLegacyTagged = !!metadata?.formbricks_plan && !metadata.formbricks_catalog;
      return { plan, catalog: (plan === "free" || plan === "pro") && !isLegacyTagged ? "Q4_26" : null };
    },
  };
});

vi.mock("./stripe-client", () => ({
  stripeClient: {
    customers: {
      create: mocks.customersCreate,
      list: mocks.customersList,
      retrieve: mocks.customersRetrieve,
      update: mocks.customersUpdate,
    },
    products: {
      list: mocks.productsList,
      retrieve: mocks.productsRetrieve,
    },
    checkout: {
      sessions: {
        create: mocks.checkoutSessionsCreate,
        retrieve: mocks.checkoutSessionsRetrieve,
      },
    },
    invoices: {
      retrieve: mocks.invoicesRetrieve,
      createPreview: mocks.invoicesCreatePreview,
      list: mocks.invoicesList,
    },
    invoiceItems: { list: mocks.invoiceItemsList },
    quotes: { list: mocks.quotesList },
    subscriptions: {
      list: mocks.subscriptionsList,
      create: mocks.subscriptionsCreate,
      cancel: mocks.subscriptionsCancel,
      update: mocks.subscriptionsUpdate,
    },
    subscriptionSchedules: {
      create: mocks.subscriptionSchedulesCreate,
      retrieve: mocks.subscriptionSchedulesRetrieve,
      update: mocks.subscriptionSchedulesUpdate,
      release: mocks.subscriptionSchedulesRelease,
      list: mocks.subscriptionSchedulesList,
    },
    prices: { list: mocks.pricesList, retrieve: mocks.pricesRetrieve },
    paymentMethods: { retrieve: mocks.paymentMethodsRetrieve },
    paymentIntents: { retrieve: mocks.paymentIntentsRetrieve },
    entitlements: {
      activeEntitlements: {
        list: mocks.entitlementsList,
      },
    },
  },
}));

describe("organization-billing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isCloud = true;
    mocks.getBillingCacheKey.mockReturnValue("billing-cache-key");
    mocks.getBillingSyncLockKey.mockImplementation(
      (organizationId: string) => `org:${organizationId}:billing-sync-lock`
    );
    mocks.getCustomCacheKey.mockImplementation(
      (namespace: string, identifier: string, subresource?: string) =>
        [namespace, identifier, subresource].filter(Boolean).join(":")
    );
    mocks.cacheWithCache.mockImplementation(async (fn: () => Promise<unknown>) => await fn());
    mocks.cacheWithCacheNullable.mockImplementation(async (fn: () => Promise<unknown>) => await fn());
    // Default: the read-through single-flight lock is acquired, so stale-sync tests exercise the sync.
    mocks.cacheTryLock.mockResolvedValue({ ok: true, data: true });
    mocks.cacheRunRedisOperation.mockResolvedValue(1);
    mocks.getCloudPlanFromProduct.mockReturnValue("pro");
    mocks.subscriptionsList.mockResolvedValue({ data: [] });
    mocks.customersList.mockResolvedValue({ data: [] });
    // Default upgrade-preview invoice total (overridden per-test where relevant).
    mocks.invoicesCreatePreview.mockResolvedValue({ amount_due: 8900, currency: "usd" });
    mocks.prismaMembershipFindFirst.mockResolvedValue(null);
    mocks.productsList.mockResolvedValue({
      data: [
        {
          id: "prod_hobby",
          metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "free" },
          active: true,
          default_price: null,
        },
      ],
    });
    mocks.productsRetrieve.mockImplementation((productId: string) =>
      Promise.resolve({
        id: productId,
        active: true,
        metadata:
          productId === "prod_hobby"
            ? { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "free" }
            : productId === "prod_pro"
              ? { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" }
              : productId === "prod_scale"
                ? { formbricks_plan: "scale" }
                : {},
      })
    );
    mocks.pricesList.mockResolvedValue({
      data: [
        {
          id: "price_hobby_monthly",
          active: true,
          currency: "usd",
          unit_amount: 0,
          metadata: {
            formbricks_catalog: "Q4_26",
            formbricks_catalog_plan: "free",
            formbricks_price_kind: "base",
            formbricks_interval: "monthly",
          },
          recurring: { usage_type: "licensed", interval: "month" },
          product: {
            id: "prod_hobby",
            active: true,
            metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "free" },
          },
        },
        {
          id: "price_pro_monthly",
          active: true,
          currency: "usd",
          unit_amount: 8900,
          metadata: {
            formbricks_catalog: "Q4_26",
            formbricks_catalog_plan: "pro",
            formbricks_price_kind: "base",
            formbricks_interval: "monthly",
          },
          recurring: { usage_type: "licensed", interval: "month" },
          product: {
            id: "prod_pro",
            active: true,
            metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" },
          },
        },
        {
          id: "price_pro_yearly",
          active: true,
          currency: "usd",
          unit_amount: 89000,
          metadata: {
            formbricks_catalog: "Q4_26",
            formbricks_catalog_plan: "pro",
            formbricks_price_kind: "base",
            formbricks_interval: "yearly",
          },
          recurring: { usage_type: "licensed", interval: "year" },
          product: {
            id: "prod_pro",
            active: true,
            metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" },
          },
        },
        {
          id: "price_pro_responses",
          active: true,
          currency: "usd",
          unit_amount: 0,
          metadata: {
            formbricks_catalog: "Q4_26",
            formbricks_catalog_plan: "pro",
            formbricks_price_kind: "responses",
            formbricks_interval: "monthly",
          },
          recurring: { usage_type: "metered", interval: "month" },
          product: {
            id: "prod_pro",
            active: true,
            metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" },
          },
        },
        {
          id: "price_scale_monthly",
          active: true,
          currency: "usd",
          unit_amount: 39000,
          metadata: {
            formbricks_plan: "scale",
            formbricks_price_kind: "base",
            formbricks_interval: "monthly",
          },
          recurring: { usage_type: "licensed", interval: "month" },
          product: { id: "prod_scale", active: true, metadata: { formbricks_plan: "scale" } },
        },
        {
          id: "price_scale_yearly",
          active: true,
          currency: "usd",
          unit_amount: 390000,
          metadata: {
            formbricks_plan: "scale",
            formbricks_price_kind: "base",
            formbricks_interval: "yearly",
          },
          recurring: { usage_type: "licensed", interval: "year" },
          product: { id: "prod_scale", active: true, metadata: { formbricks_plan: "scale" } },
        },
        {
          id: "price_scale_responses",
          active: true,
          currency: "usd",
          unit_amount: 0,
          metadata: {
            formbricks_plan: "scale",
            formbricks_price_kind: "responses",
            formbricks_interval: "monthly",
          },
          recurring: { usage_type: "metered", interval: "month" },
          product: { id: "prod_scale", active: true, metadata: { formbricks_plan: "scale" } },
        },
      ],
      has_more: false,
    });
    mocks.pricesRetrieve.mockImplementation((priceId: string) => {
      const pricesById: Record<string, unknown> = {
        price_hobby_monthly: {
          id: "price_hobby_monthly",
          active: true,
          currency: "usd",
          unit_amount: 0,
          metadata: {
            formbricks_catalog: "Q4_26",
            formbricks_catalog_plan: "free",
            formbricks_price_kind: "base",
            formbricks_interval: "monthly",
          },
          recurring: { usage_type: "licensed", interval: "month" },
          product: {
            id: "prod_hobby",
            active: true,
            metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "free" },
          },
        },
        price_pro_monthly: {
          id: "price_pro_monthly",
          active: true,
          currency: "usd",
          unit_amount: 8900,
          metadata: {
            formbricks_catalog: "Q4_26",
            formbricks_catalog_plan: "pro",
            formbricks_price_kind: "base",
            formbricks_interval: "monthly",
          },
          recurring: { usage_type: "licensed", interval: "month" },
          product: {
            id: "prod_pro",
            active: true,
            metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" },
          },
        },
        price_pro_responses: {
          id: "price_pro_responses",
          active: true,
          currency: "usd",
          unit_amount: 0,
          metadata: {
            formbricks_catalog: "Q4_26",
            formbricks_catalog_plan: "pro",
            formbricks_price_kind: "responses",
            formbricks_interval: "monthly",
          },
          recurring: { usage_type: "metered", interval: "month" },
          product: {
            id: "prod_pro",
            active: true,
            metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" },
          },
        },
      };
      const price = pricesById[priceId];
      if (!price) {
        return Promise.reject(new Error(`Unknown mocked price ${priceId}`));
      }
      return Promise.resolve(price);
    });
    mocks.entitlementsList.mockResolvedValue({ data: [], has_more: false });
    mocks.prismaOrganizationBillingCreate.mockResolvedValue({
      stripeCustomerId: null,
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: null,
    });
    mocks.subscriptionSchedulesCreate.mockResolvedValue({
      id: "sched_new",
      current_phase: { start_date: 1739923200, end_date: 1742515200 },
      phases: [{ start_date: 1739923200, end_date: 1742515200, items: [] }],
    });
    mocks.subscriptionSchedulesRetrieve.mockResolvedValue({
      id: "sched_existing",
      current_phase: { start_date: 1739923200, end_date: 1742515200 },
      phases: [{ start_date: 1739923200, end_date: 1742515200, items: [] }],
    });
    mocks.subscriptionSchedulesUpdate.mockImplementation((_scheduleId, input) =>
      Promise.resolve({
        id: "sched_updated",
        current_phase: { start_date: 1739923200, end_date: 1742515200 },
        phases: input.phases,
      })
    );
    mocks.subscriptionSchedulesRelease.mockResolvedValue({});
    mocks.subscriptionsUpdate.mockResolvedValue({});
    // Default: no card at the customer level either. The payment-method check falls back to the
    // customer default when the subscription has none, so it must always resolve to a customer.
    mocks.customersRetrieve.mockResolvedValue({
      id: "cus_1",
      deleted: false,
      invoice_settings: { default_payment_method: null },
      currency: "usd",
    });
  });

  test("ensureStripeCustomerForOrganization returns null when org does not exist", async () => {
    mocks.prismaOrganizationFindUnique.mockResolvedValue(null);

    const result = await ensureStripeCustomerForOrganization("org_missing");

    expect(result).toEqual({ customerId: null });
    expect(mocks.customersCreate).not.toHaveBeenCalled();
  });

  test("ensureStripeCustomerForOrganization always creates a fresh Stripe customer", async () => {
    mocks.prismaOrganizationFindUnique.mockResolvedValue({
      id: "org_1",
      name: "Org 1",
    });
    mocks.prismaMembershipFindFirst.mockResolvedValue({
      user: { email: "owner@example.com", name: "Owner Name" },
    });
    mocks.customersCreate.mockResolvedValue({ id: "cus_new" });

    const result = await ensureStripeCustomerForOrganization("org_1");

    expect(result).toEqual({ customerId: "cus_new" });
    expect(mocks.customersCreate).toHaveBeenCalledWith(
      {
        name: "Owner Name",
        email: "owner@example.com",
        metadata: { organizationId: "org_1", organizationName: "Org 1" },
      },
      { idempotencyKey: "ensure-customer-org_1" }
    );
    expect(mocks.prismaOrganizationBillingUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: "org_1" },
        create: expect.objectContaining({ stripeCustomerId: "cus_new" }),
        update: expect.objectContaining({ stripeCustomerId: "cus_new" }),
      })
    );
  });

  test("ensureStripeCustomerForOrganization creates and stores a Stripe customer", async () => {
    mocks.prismaOrganizationFindUnique.mockResolvedValue({
      id: "org_1",
      name: "Org 1",
    });
    mocks.prismaMembershipFindFirst.mockResolvedValue({
      user: { email: "owner@example.com", name: "Owner Name" },
    });
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: null,
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: null,
    });
    mocks.customersCreate.mockResolvedValue({ id: "cus_new" });

    const result = await ensureStripeCustomerForOrganization("org_1");

    expect(result).toEqual({ customerId: "cus_new" });
    expect(mocks.customersCreate).toHaveBeenCalledWith(
      {
        name: "Owner Name",
        email: "owner@example.com",
        metadata: { organizationId: "org_1", organizationName: "Org 1" },
      },
      { idempotencyKey: "ensure-customer-org_1" }
    );
    expect(mocks.prismaOrganizationBillingUpsert).toHaveBeenCalledWith({
      where: { organizationId: "org_1" },
      create: expect.objectContaining({
        organizationId: "org_1",
        stripeCustomerId: "cus_new",
      }),
      update: expect.objectContaining({
        stripeCustomerId: "cus_new",
        stripe: expect.objectContaining({
          lastSyncedAt: expect.any(String),
        }),
      }),
    });
    expect(mocks.cacheDel).toHaveBeenCalledWith(["billing-cache-key"]);
  });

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

  test("syncOrganizationBillingFromStripe ignores duplicate webhook events", async () => {
    const billing = {
      stripeCustomerId: "cus_1",
      stripe: {
        lastSyncedEventId: "evt_1",
        lastStripeEventCreatedAt: new Date("2026-02-19T00:00:00.000Z").toISOString(),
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

    const result = await syncOrganizationBillingFromStripe("org_1", { id: "evt_1", created: 1739923200 });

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

  describe("extra workspaces in the billing sync (ENG-7576)", () => {
    const proItem = (interval: "month" | "year" = "month") => ({
      id: "si_base",
      quantity: 1,
      price: {
        id: interval === "month" ? "price_pro_monthly" : "price_pro_yearly",
        metadata: {
          formbricks_catalog: "Q4_26",
          formbricks_catalog_plan: "pro",
          formbricks_price_kind: "base",
        },
        product: {
          id: "prod_pro",
          metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" },
        },
        recurring: { usage_type: "licensed", interval },
      },
    });
    const workspaceItem = (quantity: number, metadata: Record<string, string>) => ({
      id: "si_workspaces",
      quantity,
      price: {
        id: "price_pro_workspaces_monthly",
        metadata: { ...metadata, formbricks_price_kind: "workspaces" },
        product: { id: "prod_pro", metadata },
        recurring: { usage_type: "licensed", interval: "month" },
      },
    });
    const currentCatalogPro = { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" };
    const syncWithItems = async (items: unknown[], entitlement = "workspace-limit-1") => {
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 1, monthly: { responses: 1000 } },
        usageCycleAnchor: new Date(),
        stripe: { lastSyncedEventId: null },
      });
      mocks.subscriptionsList.mockResolvedValue({
        data: [{ id: "sub_1", status: "active", billing_cycle_anchor: 1739923200, items: { data: items } }],
      });
      mocks.entitlementsList.mockResolvedValue({
        data: [
          { id: "ent_0", lookup_key: entitlement },
          { id: "ent_1", lookup_key: "responses-included-1000" },
        ],
        has_more: false,
      });
      return syncOrganizationBillingFromStripe("org_1", { id: "evt_new", created: 1739923300 });
    };

    test("the limit is the plan's included workspaces plus the quantity of extra workspaces", async () => {
      const result = await syncWithItems([proItem(), workspaceItem(2, currentCatalogPro)]);

      expect(result?.limits.workspaces).toBe(3);
      expect(result?.stripe?.extraWorkspaces).toEqual({
        quantity: 2,
        scheduledQuantity: null,
        scheduledAt: null,
      });
    });

    test("without extra workspaces the limit is the plan's included number", async () => {
      const result = await syncWithItems([proItem()]);

      expect(result?.limits.workspaces).toBe(1);
      expect(result?.stripe?.extraWorkspaces).toEqual({
        quantity: 0,
        scheduledQuantity: null,
        scheduledAt: null,
      });
    });

    test("a legacy plan keeps the limit its plan gives, whatever else is on the subscription", async () => {
      mocks.getCloudPlanFromProduct.mockReturnValue("scale");
      const result = await syncWithItems(
        [
          {
            id: "si_scale",
            quantity: 1,
            price: {
              id: "price_scale_monthly",
              metadata: { formbricks_plan: "scale", formbricks_price_kind: "base" },
              product: { id: "prod_scale", metadata: { formbricks_plan: "scale" } },
              recurring: { usage_type: "licensed", interval: "month" },
            },
          },
          workspaceItem(4, { formbricks_plan: "scale" }),
        ],
        "workspace-limit-5"
      );

      expect(result?.limits.workspaces).toBe(5);
    });

    test("an unlimited plan stays unlimited", async () => {
      const result = await syncWithItems(
        [proItem(), workspaceItem(2, currentCatalogPro)],
        "workspace-limit-unlimited"
      );

      expect(result?.limits.workspaces).toBeNull();
    });

    test("a lower quantity scheduled for the renewal keeps the current limit until then", async () => {
      mocks.subscriptionSchedulesRetrieve.mockResolvedValue({
        id: "sub_sched_1",
        current_phase: { start_date: 1739923200, end_date: 1742342400 },
        phases: [
          {
            start_date: 1739923200,
            end_date: 1742342400,
            items: [
              { price: "price_pro_monthly", quantity: 1 },
              { price: "price_pro_workspaces_monthly", quantity: 3 },
            ],
          },
          {
            start_date: 1742342400,
            end_date: 1744934400,
            items: [
              { price: "price_pro_monthly", quantity: 1 },
              { price: "price_pro_workspaces_monthly", quantity: 1 },
            ],
          },
        ],
      });
      mocks.pricesRetrieve.mockImplementation((priceId: string) =>
        Promise.resolve(
          priceId === "price_pro_workspaces_monthly"
            ? workspaceItem(1, currentCatalogPro).price
            : { ...proItem().price, id: priceId }
        )
      );
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 1, monthly: { responses: 1000 } },
        usageCycleAnchor: new Date(),
        stripe: { lastSyncedEventId: null },
      });
      mocks.subscriptionsList.mockResolvedValue({
        data: [
          {
            id: "sub_1",
            status: "active",
            billing_cycle_anchor: 1739923200,
            schedule: "sub_sched_1",
            items: { data: [proItem(), workspaceItem(3, currentCatalogPro)] },
          },
        ],
      });
      mocks.entitlementsList.mockResolvedValue({
        data: [{ id: "ent_0", lookup_key: "workspace-limit-1" }],
        has_more: false,
      });

      const result = await syncOrganizationBillingFromStripe("org_1", { id: "evt_new", created: 1739923300 });

      expect(result?.limits.workspaces).toBe(4);
      expect(result?.stripe?.extraWorkspaces).toEqual({
        quantity: 3,
        scheduledQuantity: 1,
        scheduledAt: new Date(1742342400 * 1000).toISOString(),
      });
      // Only the quantity changes at the renewal: this is no plan change.
      expect(result?.stripe?.pendingChange).toBeNull();
    });
  });

  describe("changeExtraWorkspaces (ENG-7576)", () => {
    const currentCatalogPro = { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" };
    const workspacePrice = (interval: "monthly" | "yearly") => ({
      id: `price_pro_workspaces_${interval}`,
      active: true,
      currency: "usd",
      unit_amount: interval === "monthly" ? 4900 : 58800,
      metadata: { ...currentCatalogPro, formbricks_price_kind: "workspaces", formbricks_interval: interval },
      recurring: { usage_type: "licensed", interval: interval === "monthly" ? "month" : "year" },
      product: { id: "prod_pro", active: true, metadata: currentCatalogPro },
    });
    const proBaseItem = {
      id: "si_pro_base",
      quantity: 1,
      current_period_end: 1742515200,
      price: {
        id: "price_pro_monthly",
        metadata: { ...currentCatalogPro, formbricks_price_kind: "base", formbricks_interval: "monthly" },
        product: { id: "prod_pro", metadata: currentCatalogPro, active: true },
        recurring: { usage_type: "licensed", interval: "month" },
      },
    };
    const workspaceItem = (quantity: number) => ({
      id: "si_workspaces",
      quantity,
      current_period_end: 1742515200,
      price: workspacePrice("monthly"),
    });
    const givenSubscription = (overrides: Record<string, unknown> = {}, extraWorkspaces = 0) => {
      mocks.subscriptionsList.mockResolvedValue({
        data: [
          {
            id: "sub_1",
            status: "active",
            currency: "usd",
            automatic_tax: { enabled: true },
            default_payment_method: "pm_1",
            billing_cycle_anchor: 1739923200,
            cancel_at_period_end: false,
            schedule: null,
            items: {
              data: extraWorkspaces > 0 ? [proBaseItem, workspaceItem(extraWorkspaces)] : [proBaseItem],
            },
            ...overrides,
          },
        ],
      });
    };
    const change = (quantity: number, workspacesInUse = 1, isContract = false) =>
      changeExtraWorkspaces({
        organizationId: "org_1",
        customerId: "cus_1",
        quantity,
        workspacesInUse,
        isContract,
        idempotencyKey: "extra-workspaces:org_1:key",
      });

    beforeEach(async () => {
      mocks.getCloudPlanFromProduct.mockReturnValue("pro");
      const catalogPrices = await mocks.pricesList();
      mocks.pricesList.mockResolvedValue({
        ...catalogPrices,
        data: [...catalogPrices.data, workspacePrice("monthly"), workspacePrice("yearly")],
      });
      const retrieveCatalogPrice = mocks.pricesRetrieve.getMockImplementation();
      mocks.pricesRetrieve.mockImplementation((priceId: string) =>
        Promise.resolve(
          priceId.startsWith("price_pro_workspaces_")
            ? workspacePrice(priceId.endsWith("yearly") ? "yearly" : "monthly")
            : retrieveCatalogPrice?.(priceId)
        )
      );
      mocks.entitlementsList.mockResolvedValue({
        data: [{ id: "ent_0", lookup_key: "workspace-limit-1" }],
        has_more: false,
      });
    });

    test("adds the first extra workspace now, charged pro rata", async () => {
      givenSubscription();

      const result = await change(1);

      expect(result).toEqual({ mode: "added", effectiveAt: null });
      expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(
        "sub_1",
        {
          items: [{ price: "price_pro_workspaces_monthly", quantity: 1 }],
          proration_behavior: "always_invoice",
          payment_behavior: "error_if_incomplete",
        },
        { idempotencyKey: "extra-workspaces:org_1:key:extra-workspaces" }
      );
      expect(mocks.subscriptionSchedulesUpdate).not.toHaveBeenCalled();
    });

    test("raises the number on the existing extra-workspace item", async () => {
      givenSubscription({}, 2);

      await change(3, 3);

      expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(
        "sub_1",
        expect.objectContaining({
          items: [{ id: "si_workspaces", quantity: 3 }],
          proration_behavior: "always_invoice",
        }),
        expect.anything()
      );
    });

    test("names a declined card as the refusal", async () => {
      givenSubscription();
      mocks.subscriptionsUpdate.mockRejectedValue(
        Object.assign(new Error("Your card was declined."), {
          type: "StripeCardError",
          code: "card_declined",
          decline_code: "generic_decline",
        })
      );

      await expect(change(1)).rejects.toThrow("card_declined");
    });

    test("lowers the number at the next renewal, without proration", async () => {
      givenSubscription({}, 3);

      const result = await change(1, 2);

      expect(result).toEqual({ mode: "scheduled", effectiveAt: new Date(1742515200 * 1000).toISOString() });
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
      expect(mocks.subscriptionSchedulesCreate).toHaveBeenCalledWith(
        { from_subscription: "sub_1" },
        { idempotencyKey: "extra-workspaces:org_1:key:create-schedule" }
      );
      expect(mocks.subscriptionSchedulesUpdate).toHaveBeenCalledWith(
        "sched_new",
        expect.objectContaining({
          end_behavior: "release",
          proration_behavior: "none",
          phases: [
            expect.objectContaining({
              start_date: 1739923200,
              end_date: 1742515200,
              items: [
                { price: "price_pro_monthly", quantity: 1 },
                { price: "price_pro_workspaces_monthly", quantity: 3 },
              ],
            }),
            expect.objectContaining({
              start_date: 1742515200,
              items: [
                { price: "price_pro_monthly", quantity: 1 },
                { price: "price_pro_workspaces_monthly", quantity: 1 },
              ],
            }),
          ],
        }),
        { idempotencyKey: "extra-workspaces:org_1:key:update-schedule" }
      );
    });

    test("lowering to none drops the item at the renewal", async () => {
      givenSubscription({}, 2);

      await change(0, 1);

      const phases = mocks.subscriptionSchedulesUpdate.mock.calls[0][1].phases;
      expect(phases[1].items).toEqual([{ price: "price_pro_monthly", quantity: 1 }]);
    });

    test("never lowers below the workspaces in use", async () => {
      givenSubscription({}, 3);

      await expect(change(1, 3)).rejects.toThrow("below_workspaces_in_use");
      expect(mocks.subscriptionSchedulesCreate).not.toHaveBeenCalled();
      expect(mocks.subscriptionSchedulesUpdate).not.toHaveBeenCalled();
    });

    test("adding again while a lower number is scheduled drops that schedule first", async () => {
      givenSubscription({ schedule: "sched_existing" }, 1);
      mocks.subscriptionSchedulesRetrieve.mockResolvedValue({
        id: "sched_existing",
        current_phase: { start_date: 1739923200, end_date: 1742515200 },
        phases: [
          {
            start_date: 1739923200,
            end_date: 1742515200,
            items: [
              { price: "price_pro_monthly", quantity: 1 },
              { price: "price_pro_workspaces_monthly", quantity: 1 },
            ],
          },
          {
            start_date: 1742515200,
            end_date: 1745193600,
            items: [{ price: "price_pro_monthly", quantity: 1 }],
          },
        ],
      });

      await change(2, 2);

      expect(mocks.subscriptionSchedulesRelease).toHaveBeenCalledWith(
        "sched_existing",
        { preserve_cancel_date: false },
        { idempotencyKey: "extra-workspaces:org_1:key:release-schedule" }
      );
      expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(
        "sub_1",
        expect.objectContaining({ items: [{ id: "si_workspaces", quantity: 2 }] }),
        expect.anything()
      );
    });

    test("a refused addition puts back the lower number scheduled for the renewal", async () => {
      givenSubscription({ schedule: "sched_existing" }, 2);
      mocks.subscriptionSchedulesRetrieve.mockResolvedValue({
        id: "sched_existing",
        current_phase: { start_date: 1739923200, end_date: 1742515200 },
        phases: [
          {
            start_date: 1742515200,
            end_date: 1745193600,
            items: [
              { price: "price_pro_monthly", quantity: 1 },
              { price: "price_pro_workspaces_monthly", quantity: 1 },
            ],
          },
        ],
      });
      mocks.subscriptionsUpdate.mockRejectedValue(
        Object.assign(new Error("Your card was declined."), {
          type: "StripeCardError",
          code: "card_declined",
          decline_code: "generic_decline",
        })
      );

      await expect(change(3, 2)).rejects.toThrow("card_declined");

      expect(mocks.subscriptionSchedulesRelease).toHaveBeenCalled();
      expect(mocks.subscriptionSchedulesCreate).toHaveBeenCalledWith(
        { from_subscription: "sub_1" },
        { idempotencyKey: "extra-workspaces:org_1:key:restore:create-schedule" }
      );
      const phases = mocks.subscriptionSchedulesUpdate.mock.calls[0][1].phases;
      expect(phases[1].items).toEqual([
        { price: "price_pro_monthly", quantity: 1 },
        { price: "price_pro_workspaces_monthly", quantity: 1 },
      ]);
    });

    test("an addition with an unknown outcome leaves the scheduled reduction dropped", async () => {
      givenSubscription({ schedule: "sched_existing" }, 2);
      mocks.subscriptionSchedulesRetrieve.mockResolvedValue({
        id: "sched_existing",
        current_phase: { start_date: 1739923200, end_date: 1742515200 },
        phases: [
          {
            start_date: 1742515200,
            end_date: 1745193600,
            items: [
              { price: "price_pro_monthly", quantity: 1 },
              { price: "price_pro_workspaces_monthly", quantity: 1 },
            ],
          },
        ],
      });
      mocks.subscriptionsUpdate.mockRejectedValue(
        Object.assign(new Error("Request timed out"), { type: "StripeConnectionError" })
      );

      await expect(change(3, 2)).rejects.toThrow("Request timed out");

      expect(mocks.subscriptionSchedulesRelease).toHaveBeenCalled();
      expect(mocks.subscriptionSchedulesCreate).not.toHaveBeenCalled();
      expect(mocks.subscriptionSchedulesUpdate).not.toHaveBeenCalled();
    });

    test("an addition for a customer without a tax location keeps the scheduled reduction", async () => {
      givenSubscription({ schedule: "sched_existing", automatic_tax: { enabled: false } }, 2);
      mocks.customersRetrieve.mockResolvedValue({
        id: "cus_1",
        deleted: false,
        invoice_settings: { default_payment_method: "pm_1" },
        tax: { automatic_tax: "unrecognized_location" },
      });

      await expect(change(3, 2)).rejects.toThrow("tax_location_required");

      expect(mocks.subscriptionSchedulesRelease).not.toHaveBeenCalled();
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    });

    test("a failed automatic-tax step puts back the lower number: the quantity write never started", async () => {
      givenSubscription({ schedule: "sched_existing", automatic_tax: { enabled: false } }, 2);
      mocks.customersRetrieve.mockResolvedValue({
        id: "cus_1",
        deleted: false,
        invoice_settings: { default_payment_method: "pm_1" },
        tax: { automatic_tax: "supported" },
      });
      mocks.subscriptionSchedulesRetrieve.mockResolvedValue({
        id: "sched_existing",
        current_phase: { start_date: 1739923200, end_date: 1742515200 },
        phases: [
          {
            start_date: 1742515200,
            end_date: 1745193600,
            items: [
              { price: "price_pro_monthly", quantity: 1 },
              { price: "price_pro_workspaces_monthly", quantity: 1 },
            ],
          },
        ],
      });
      mocks.subscriptionsUpdate.mockRejectedValueOnce(
        Object.assign(new Error("Request timed out"), { type: "StripeConnectionError" })
      );

      await expect(change(3, 2)).rejects.toThrow("Request timed out");

      expect(mocks.subscriptionsUpdate).toHaveBeenCalledTimes(1);
      expect(mocks.subscriptionsUpdate.mock.calls[0][1]).toEqual({ automatic_tax: { enabled: true } });
      expect(mocks.subscriptionSchedulesCreate).toHaveBeenCalledWith(
        { from_subscription: "sub_1" },
        { idempotencyKey: "extra-workspaces:org_1:key:restore:create-schedule" }
      );
      const phases = mocks.subscriptionSchedulesUpdate.mock.calls[0][1].phases;
      expect(phases[1].items).toEqual([
        { price: "price_pro_monthly", quantity: 1 },
        { price: "price_pro_workspaces_monthly", quantity: 1 },
      ]);
    });

    test("keeping the current number undoes a lower number scheduled for the renewal", async () => {
      givenSubscription({ schedule: "sched_existing" }, 2);
      mocks.subscriptionSchedulesRetrieve.mockResolvedValue({
        id: "sched_existing",
        current_phase: { start_date: 1739923200, end_date: 1742515200 },
        phases: [
          {
            start_date: 1742515200,
            end_date: 1745193600,
            items: [
              { price: "price_pro_monthly", quantity: 1 },
              { price: "price_pro_workspaces_monthly", quantity: 1 },
            ],
          },
        ],
      });

      const result = await change(2, 2);

      expect(result).toEqual({ mode: "kept", effectiveAt: null });
      expect(mocks.subscriptionSchedulesRelease).toHaveBeenCalledWith(
        "sched_existing",
        { preserve_cancel_date: false },
        expect.anything()
      );
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    });

    test("is refused while a plan change is pending", async () => {
      givenSubscription({ cancel_at_period_end: true });

      await expect(change(1)).rejects.toThrow("plan_change_pending");
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    });

    test("needs a card on file", async () => {
      givenSubscription({ default_payment_method: null });

      await expect(change(1)).rejects.toThrow("payment_method_required");
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    });

    test("is not offered on Free", async () => {
      const currentCatalogFree = { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "free" };
      givenSubscription({
        items: {
          data: [
            {
              ...proBaseItem,
              price: {
                ...proBaseItem.price,
                metadata: { ...currentCatalogFree, formbricks_price_kind: "base" },
                product: { id: "prod_free", metadata: currentCatalogFree, active: true },
              },
            },
          ],
        },
      });

      await expect(change(1)).rejects.toThrow("extra_workspaces_not_available");
    });

    test("is not offered on a legacy plan", async () => {
      givenSubscription({
        items: {
          data: [
            {
              ...proBaseItem,
              price: {
                ...proBaseItem.price,
                metadata: { formbricks_plan: "pro", formbricks_price_kind: "base" },
                product: { id: "prod_pro_legacy", metadata: { formbricks_plan: "pro" }, active: true },
              },
            },
          ],
        },
      });

      await expect(change(1)).rejects.toThrow("extra_workspaces_not_available");
    });

    test("is not offered to a contract, whose contract sets the number of workspaces", async () => {
      givenSubscription();

      await expect(change(1, 1, true)).rejects.toThrow("extra_workspaces_not_available");
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    });

    test("is not offered during a Pro trial", async () => {
      givenSubscription({ status: "trialing" });

      await expect(change(1)).rejects.toThrow("extra_workspaces_not_available");
    });

    test("a scheduled switch between monthly and yearly Pro keeps the extra workspaces", async () => {
      givenSubscription({}, 2);
      mocks.customersRetrieve.mockResolvedValue({
        id: "cus_1",
        deleted: false,
        invoice_settings: { default_payment_method: "pm_1" },
        currency: "usd",
      });
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 3, monthly: { responses: 1000 } },
        usageCycleAnchor: new Date(),
        stripe: { plan: "pro", catalog: "Q4_26", interval: "monthly", hasPaymentMethod: true },
      });

      const result = await switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "yearly",
      });

      expect(result.mode).toBe("scheduled");
      const phases = mocks.subscriptionSchedulesUpdate.mock.calls[0][1].phases;
      expect(phases[1].items).toEqual([
        { price: "price_pro_yearly", quantity: 1 },
        { price: "price_pro_responses" },
        { price: "price_pro_workspaces_yearly", quantity: 2 },
      ]);
    });

    test("a switch between monthly and yearly Pro keeps a lower number scheduled for the renewal", async () => {
      givenSubscription({ schedule: "sched_existing" }, 2);
      mocks.subscriptionSchedulesRetrieve.mockResolvedValue({
        id: "sched_existing",
        current_phase: { start_date: 1739923200, end_date: 1742515200 },
        phases: [
          {
            start_date: 1739923200,
            end_date: 1742515200,
            items: [
              { price: "price_pro_monthly", quantity: 1 },
              { price: "price_pro_workspaces_monthly", quantity: 2 },
            ],
          },
          {
            start_date: 1742515200,
            end_date: 1745193600,
            items: [
              { price: "price_pro_monthly", quantity: 1 },
              { price: "price_pro_workspaces_monthly", quantity: 1 },
            ],
          },
        ],
      });
      mocks.customersRetrieve.mockResolvedValue({
        id: "cus_1",
        deleted: false,
        invoice_settings: { default_payment_method: "pm_1" },
        currency: "usd",
      });
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 3, monthly: { responses: 1000 } },
        usageCycleAnchor: new Date(),
        stripe: { plan: "pro", catalog: "Q4_26", interval: "monthly", hasPaymentMethod: true },
      });

      await switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "yearly",
      });

      const phases = mocks.subscriptionSchedulesUpdate.mock.calls[0][1].phases;
      expect(phases[1].items).toContainEqual({ price: "price_pro_workspaces_yearly", quantity: 1 });
    });
  });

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

  test("switchOrganizationToCloudPlan persists pending downgrade snapshot immediately", async () => {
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

    const result = await switchOrganizationToCloudPlan({
      organizationId: "org_1",
      customerId: "cus_1",
      targetPlan: "free",
      targetInterval: "monthly",
    });

    expect(result).toEqual({
      mode: "scheduled",
      pendingChange: {
        type: "plan_change",
        targetPlan: "free",
        targetInterval: "monthly",
        effectiveAt: new Date(1742515200 * 1000).toISOString(),
      },
      clientSecret: null,
      requiresAction: false,
    });
    expect(mocks.subscriptionSchedulesCreate).toHaveBeenCalledWith({
      from_subscription: "sub_1",
    });
    expect(mocks.subscriptionSchedulesUpdate).toHaveBeenCalledWith(
      "sched_new",
      expect.objectContaining({
        metadata: {
          organizationId: "org_1",
        },
        phases: [
          {
            start_date: 1739923200,
            end_date: 1742515200,
            items: [{ price: "price_pro_monthly", quantity: 1 }, { price: "price_pro_responses" }],
          },
          {
            start_date: 1742515200,
            items: [{ price: "price_hobby_monthly", quantity: 1 }],
            metadata: {
              organizationId: "org_1",
              targetPlan: "free",
              targetInterval: "monthly",
            },
          },
        ],
      })
    );
    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith({
      where: { organizationId: "org_1" },
      data: {
        stripe: expect.objectContaining({
          subscriptionId: "sub_1",
          plan: "pro",
          interval: "monthly",
          hasPaymentMethod: true,
          pendingChange: {
            type: "plan_change",
            targetPlan: "free",
            targetInterval: "monthly",
            effectiveAt: new Date(1742515200 * 1000).toISOString(),
          },
          lastSyncedAt: expect.any(String),
        }),
      },
    });
    expect(mocks.cacheDel).toHaveBeenCalledWith(["billing-cache-key"]);
  });

  test("switchOrganizationToCloudPlan switches a no-card trial to Hobby immediately on downgrade instead of scheduling", async () => {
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
    // No card on the subscription and none on the customer either.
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

    const result = await switchOrganizationToCloudPlan({
      organizationId: "org_1",
      customerId: "cus_1",
      targetPlan: "free",
      targetInterval: "monthly",
    });

    expect(result).toEqual({
      mode: "immediate",
      pendingChange: null,
      clientSecret: null,
      requiresAction: false,
    });
    // The trial ends now and the subscription moves straight to the free Hobby items — no schedule,
    // no cancel_at_period_end, no charge.
    expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith("sub_trial", {
      items: [
        { id: "si_pro_base", deleted: true },
        { price: "price_hobby_monthly", quantity: 1 },
      ],
      trial_end: "now",
      cancel_at: "",
      proration_behavior: "none",
      trial_settings: { end_behavior: { missing_payment_method: "create_invoice" } },
    });
    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalledWith("sub_trial", {
      cancel_at_period_end: true,
    });
    expect(mocks.subscriptionSchedulesCreate).not.toHaveBeenCalled();
    expect(mocks.subscriptionSchedulesUpdate).not.toHaveBeenCalled();
    // Any prior pending downgrade snapshot is nulled — the switch is applied immediately.
    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith({
      where: { organizationId: "org_1" },
      data: {
        stripe: expect.objectContaining({
          pendingChange: null,
        }),
      },
    });
  });

  test("switchOrganizationToCloudPlan switches a CARD-BACKED trial to Hobby immediately on downgrade instead of scheduling", async () => {
    // A card-backed trial opting back to Hobby also switches immediately to the free Hobby plan —
    // never build a schedule whose phase 1 is a billable Pro phase (charging the trial early), and
    // never leave the user on the paid trial they explicitly left.
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_trial",
          status: "trialing",
          billing_cycle_anchor: 1739923200,
          cancel_at_period_end: false,
          // Card IS on the subscription — previously this fell through to the scheduled path.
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

    const result = await switchOrganizationToCloudPlan({
      organizationId: "org_1",
      customerId: "cus_1",
      targetPlan: "free",
      targetInterval: "monthly",
    });

    expect(result.mode).toBe("immediate");
    expect(result.pendingChange).toBeNull();
    // Switched to the free Hobby items now, NOT scheduled or cancelled at period end.
    expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith("sub_trial", {
      items: [
        { id: "si_pro_base", deleted: true },
        { price: "price_hobby_monthly", quantity: 1 },
      ],
      trial_end: "now",
      cancel_at: "",
      proration_behavior: "none",
      trial_settings: { end_behavior: { missing_payment_method: "create_invoice" } },
    });
    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalledWith("sub_trial", {
      cancel_at_period_end: true,
    });
    expect(mocks.subscriptionSchedulesCreate).not.toHaveBeenCalled();
    expect(mocks.subscriptionSchedulesUpdate).not.toHaveBeenCalled();
  });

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

  test("switchOrganizationToCloudPlan releases a stray schedule before switching a no-card trial to Hobby on downgrade", async () => {
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_trial",
          status: "trialing",
          billing_cycle_anchor: 1739923200,
          cancel_at_period_end: false,
          default_payment_method: null,
          trial_end: 1742515200,
          schedule: "sched_trial",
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

    const result = await switchOrganizationToCloudPlan({
      organizationId: "org_1",
      customerId: "cus_1",
      targetPlan: "free",
      targetInterval: "monthly",
    });

    expect(result.mode).toBe("immediate");
    // The stray schedule (which would otherwise rebuild the trial into a billable Pro phase) is
    // released first, then the trial ends and moves straight to the free Hobby items.
    expect(mocks.subscriptionSchedulesRelease).toHaveBeenCalledWith("sched_trial", {
      preserve_cancel_date: false,
    });
    expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith("sub_trial", {
      items: [
        { id: "si_pro_base", deleted: true },
        { price: "price_hobby_monthly", quantity: 1 },
      ],
      trial_end: "now",
      cancel_at: "",
      proration_behavior: "none",
      trial_settings: { end_behavior: { missing_payment_method: "create_invoice" } },
    });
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

  // Shared fixture: an active Free subscription with a card on file, so Pro is an immediate upgrade.
  const setupActiveFreeSubscription = () => {
    mocks.getCloudPlanFromProduct.mockImplementation((product: { id?: string } | string) => {
      const productId = typeof product === "string" ? product : product.id;
      return productId === "prod_hobby" ? "free" : "pro";
    });
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_1",
          status: "active",
          automatic_tax: { enabled: true },
          billing_cycle_anchor: 1739923200,
          cancel_at_period_end: false,
          schedule: null,
          items: {
            data: [
              {
                id: "si_free_base",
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
      limits: { workspaces: 1, monthly: { responses: 100 } },
      usageCycleAnchor: new Date(),
      stripe: {
        subscriptionId: "sub_1",
        plan: "free",
        catalog: "Q4_26",
        interval: "monthly",
        hasPaymentMethod: true,
      },
    });
  };

  test("switchOrganizationToCloudPlan uses pending_if_incomplete for immediate upgrades so the plan is granted only once paid", async () => {
    setupActiveFreeSubscription();

    await switchOrganizationToCloudPlan({
      organizationId: "org_1",
      customerId: "cus_1",
      targetPlan: "pro",
      targetInterval: "monthly",
    });

    expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(
      "sub_1",
      expect.objectContaining({
        payment_behavior: "pending_if_incomplete",
        proration_behavior: "always_invoice",
      })
    );
  });

  test("an immediate upgrade Stripe refuses with a card error is refused with the card's reason", async () => {
    setupActiveFreeSubscription();
    mocks.subscriptionsUpdate.mockRejectedValue(
      Object.assign(new Error("Your card has expired."), { type: "StripeCardError", code: "expired_card" })
    );

    await expect(
      switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      })
    ).rejects.toMatchObject({ name: "OperationNotAllowedError", message: "card_expired" });
  });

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

  test("switchOrganizationToCloudPlan preserves an existing schedule when an immediate upgrade fails", async () => {
    mocks.getCloudPlanFromProduct.mockReturnValue("free");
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
                id: "si_free_base",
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
    mocks.subscriptionsUpdate.mockRejectedValue(new Error("stripe update failed"));

    await expect(
      switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      })
    ).rejects.toThrow("stripe update failed");

    expect(mocks.subscriptionSchedulesRelease).not.toHaveBeenCalledWith("sched_existing", {
      preserve_cancel_date: false,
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

  test("undoPendingOrganizationPlanChange on a trial keeps its Hobby fallback while dropping the flag", async () => {
    // Clearing cancel_at_period_end would also clear cancel_at, so a saved card would be billed at trial end.
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_trial",
          status: "trialing",
          billing_cycle_anchor: 1739923200,
          cancel_at_period_end: true,
          cancel_at: 1742515200,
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
      },
    });

    await undoPendingOrganizationPlanChange("org_1", "cus_1");

    expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith("sub_trial", { cancel_at: 1742515200 });
    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalledWith("sub_trial", { cancel_at_period_end: false });
    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { stripe: expect.objectContaining({ pendingChange: null }) },
      })
    );
  });

  test("undoPendingOrganizationPlanChange on a trial with a schedule re-applies the fallback after releasing it", async () => {
    // Releasing the schedule can drop its cancellation, so cancel_at is set again at the exact trial end.
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_trial",
          status: "trialing",
          billing_cycle_anchor: 1739923200,
          cancel_at_period_end: false,
          cancel_at: 1742515200,
          trial_end: 1742515200,
          schedule: "sched_trial",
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
      },
    });

    await undoPendingOrganizationPlanChange("org_1", "cus_1");

    expect(mocks.subscriptionSchedulesRelease).toHaveBeenCalledWith("sched_trial", {
      preserve_cancel_date: false,
    });
    expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith("sub_trial", { cancel_at: 1742515200 });
    expect(mocks.subscriptionSchedulesRelease.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.subscriptionsUpdate.mock.invocationCallOrder[0]
    );
    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalledWith("sub_trial", { cancel_at_period_end: false });
    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { stripe: expect.objectContaining({ pendingChange: null }) },
      })
    );
  });

  test("undoPendingOrganizationPlanChange clears the pending snapshot", async () => {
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
        pendingChange: {
          type: "plan_change",
          targetPlan: "free",
          targetInterval: "monthly",
          effectiveAt: new Date(1742515200 * 1000).toISOString(),
        },
      },
    });

    await undoPendingOrganizationPlanChange("org_1", "cus_1");

    expect(mocks.subscriptionSchedulesRelease).toHaveBeenCalledWith("sched_existing", {
      preserve_cancel_date: false,
    });
    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith({
      where: { organizationId: "org_1" },
      data: {
        stripe: expect.objectContaining({
          subscriptionId: "sub_1",
          plan: "pro",
          interval: "monthly",
          pendingChange: null,
          lastSyncedAt: expect.any(String),
        }),
      },
    });
  });

  test("syncOrganizationBillingFromStripe stores unlimited responses when entitlement is unlimited", async () => {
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
                  product: { id: "prod_scale", metadata: { formbricks_plan: "scale" } },
                  recurring: { usage_type: "licensed", interval: "month" },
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
        { id: "ent_1", lookup_key: "responses-included-unlimited" },
      ],
      has_more: false,
    });

    const result = await syncOrganizationBillingFromStripe("org_1", {
      id: "evt_unlimited",
      created: 1739923300,
    });

    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith({
      where: { organizationId: "org_1" },
      data: expect.objectContaining({
        limits: {
          workspaces: 5,
          monthly: {
            responses: null,
            workflowRuns: null,
          },
        },
        stripe: expect.objectContaining({
          features: ["workspace-limit-5", "responses-included-unlimited"],
          lastSyncedEventId: "evt_unlimited",
        }),
      }),
    });
    expect(result?.limits.monthly.responses).toBeNull();
    expect(result?.stripe?.features).toEqual(["workspace-limit-5", "responses-included-unlimited"]);
  });

  test("syncOrganizationBillingFromStripe mirrors a pending downgrade from subscription schedule", async () => {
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
          cancel_at_period_end: false,
          schedule: { id: "sched_1" },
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
                  },
                  recurring: { usage_type: "licensed", interval: "month" },
                },
              },
            ],
          },
        },
      ],
    });
    mocks.subscriptionSchedulesRetrieve.mockResolvedValue({
      id: "sched_1",
      current_phase: { start_date: 1739923200, end_date: 1742515200 },
      phases: [
        {
          start_date: 1739923200,
          end_date: 1742515200,
          items: [{ price: "price_pro_monthly", quantity: 1 }],
        },
        {
          start_date: 1742515200,
          items: [{ price: "price_hobby_monthly", quantity: 1 }],
        },
      ],
    });

    const result = await syncOrganizationBillingFromStripe("org_1", {
      id: "evt_schedule",
      created: 1739923300,
    });

    expect(mocks.subscriptionsList).toHaveBeenCalledWith({
      customer: "cus_1",
      status: "all",
      limit: 20,
      expand: ["data.schedule"],
    });
    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith({
      where: { organizationId: "org_1" },
      data: {
        stripeCustomerId: "cus_1",
        limits: {
          workspaces: 3,
          monthly: {
            responses: 1500,
            workflowRuns: null,
          },
        },
        stripe: expect.objectContaining({
          plan: "pro",
          pendingChange: {
            type: "plan_change",
            targetPlan: "free",
            targetInterval: "monthly",
            effectiveAt: new Date(1742515200 * 1000).toISOString(),
          },
        }),
        usageCycleAnchor: expect.any(Date),
      },
    });
    expect(result?.stripe?.pendingChange).toEqual({
      type: "plan_change",
      targetPlan: "free",
      targetInterval: "monthly",
      effectiveAt: new Date(1742515200 * 1000).toISOString(),
    });
  });

  test("syncOrganizationBillingFromStripe prefers unlimited responses over numeric response entitlements", async () => {
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: {},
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
                  product: { id: "prod_scale", metadata: { formbricks_plan: "scale" } },
                  recurring: { usage_type: "licensed", interval: "month" },
                },
              },
            ],
          },
        },
      ],
    });
    mocks.entitlementsList.mockResolvedValue({
      data: [
        { id: "ent_0", lookup_key: "responses-included-500" },
        { id: "ent_1", lookup_key: "responses-included-unlimited" },
      ],
      has_more: false,
    });

    const result = await syncOrganizationBillingFromStripe("org_1");

    expect(result?.limits.monthly.responses).toBeNull();
    expect(result?.stripe?.features).toEqual(["responses-included-500", "responses-included-unlimited"]);
  });

  test("syncOrganizationBillingFromStripe preserves previous response limit when no response entitlement exists", async () => {
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: {
        workspaces: 3,
        monthly: {
          responses: 500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: {},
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
                  recurring: { usage_type: "licensed", interval: "month" },
                },
              },
            ],
          },
        },
      ],
    });
    mocks.entitlementsList.mockResolvedValue({
      data: [{ id: "ent_0", lookup_key: "workspace-limit-5" }],
      has_more: false,
    });

    const result = await syncOrganizationBillingFromStripe("org_1");

    expect(result?.limits.monthly.responses).toBe(500);
    expect(result?.stripe?.features).toEqual(["workspace-limit-5"]);
  });

  test("syncOrganizationBillingFromStripe prefers higher-tier active subscription over Free", async () => {
    mocks.getCloudPlanFromProduct.mockImplementation(
      (product: { metadata?: { formbricks_catalog_plan?: string } }) => {
        if (product.metadata?.formbricks_catalog_plan === "free") return "free";
        if (product.metadata?.formbricks_catalog_plan === "pro") return "pro";
        return "unknown";
      }
    );
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: {},
    });
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_hobby",
          created: 1739923100,
          status: "active",
          billing_cycle_anchor: 1739923100,
          items: {
            data: [
              {
                price: {
                  metadata: {},
                  product: {
                    id: "prod_hobby",
                    metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "free" },
                  },
                  recurring: { usage_type: "licensed", interval: "month" },
                },
              },
            ],
          },
        },
        {
          id: "sub_pro",
          created: 1739923200,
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
                  recurring: { usage_type: "licensed", interval: "month" },
                },
              },
            ],
          },
        },
      ],
    });

    const result = await syncOrganizationBillingFromStripe("org_1");

    expect(result?.stripe?.subscriptionId).toBe("sub_pro");
    expect(result?.stripe?.plan).toBe("pro");
  });

  describe("syncOrganizationBillingFromStripe paid-subscription lifecycle events", () => {
    const buildActiveSubscription = (
      plan: "pro" | "scale",
      status: "active" | "past_due" | "unpaid" | "paused" | "trialing"
    ) => ({
      id: `sub_${plan}`,
      created: 1739923200,
      status,
      billing_cycle_anchor: 1739923200,
      items: {
        data: [
          {
            price: {
              metadata: {
                formbricks_plan: plan,
                formbricks_price_kind: "base",
                formbricks_interval: "monthly",
              },
              product: { id: `prod_${plan}`, metadata: { formbricks_plan: plan } },
              recurring: { usage_type: "licensed", interval: "month" },
            },
          },
        ],
      },
    });

    beforeEach(() => {
      // Resolve the cloud plan from product metadata so each case can drive its own plan.
      mocks.getCloudPlanFromProduct.mockImplementation(
        (product: { metadata?: { formbricks_plan?: string } }) =>
          product.metadata?.formbricks_plan ?? "unknown"
      );
      mocks.entitlementsList.mockResolvedValue({ data: [], has_more: false });
      mocks.prismaMembershipFindFirst.mockResolvedValue({
        user: { id: "owner_1", email: "owner@example.com", name: "Owner" },
      });
    });

    // status/plan here describe the persisted snapshot before the sync; `incoming` is what
    // Stripe now resolves to (empty subscription list ⇒ hobby / canceled).
    const cases: {
      name: string;
      existingStripe: Record<string, unknown>;
      incoming: {
        plan: "pro" | "scale";
        status: "active" | "past_due" | "unpaid" | "paused" | "trialing";
      } | null;
      expectedEvent: "subscription_started" | "subscription_canceled" | "subscription_updated" | null;
      expectedPlan?: string | null;
    }[] = [
      {
        name: "emits subscription_started on first paid activation",
        existingStripe: { plan: "free", subscriptionStatus: null },
        incoming: { plan: "pro", status: "active" },
        expectedEvent: "subscription_started",
        expectedPlan: "pro",
      },
      {
        name: "emits subscription_canceled on voluntary cancel (active → ended)",
        existingStripe: { plan: "pro", subscriptionStatus: "active", interval: "monthly" },
        incoming: null,
        expectedEvent: "subscription_canceled",
        expectedPlan: "pro",
      },
      {
        name: "emits subscription_canceled on involuntary (dunning) churn (past_due → ended)",
        existingStripe: { plan: "pro", subscriptionStatus: "past_due", interval: "monthly" },
        incoming: null,
        expectedEvent: "subscription_canceled",
        expectedPlan: "pro",
      },
      {
        name: "emits subscription_updated on Pro → Scale switch",
        existingStripe: { plan: "pro", subscriptionStatus: "active", interval: "monthly" },
        incoming: { plan: "scale", status: "active" },
        expectedEvent: "subscription_updated",
        expectedPlan: "scale",
      },
      {
        name: "emits nothing on dunning recovery (past_due → active, same plan)",
        existingStripe: { plan: "pro", subscriptionStatus: "past_due", interval: "monthly" },
        incoming: { plan: "pro", status: "active" },
        expectedEvent: null,
      },
      {
        name: "emits nothing when a trial lapses without conversion (trialing → ended)",
        existingStripe: { plan: "pro", subscriptionStatus: "trialing", interval: "monthly" },
        incoming: null,
        expectedEvent: null,
      },
      {
        name: "emits nothing when an active paid plan is unchanged",
        existingStripe: { plan: "pro", subscriptionStatus: "active", interval: "monthly" },
        incoming: { plan: "pro", status: "active" },
        expectedEvent: null,
      },
    ];

    test.each(cases)("$name", async ({ existingStripe, incoming, expectedEvent, expectedPlan }) => {
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 3, monthly: { responses: 1500 } },
        usageCycleAnchor: new Date(),
        stripe: { ...existingStripe, lastSyncedEventId: null },
      });
      mocks.subscriptionsList.mockResolvedValue({
        data: incoming ? [buildActiveSubscription(incoming.plan, incoming.status)] : [],
      });

      await syncOrganizationBillingFromStripe("org_1", { id: "evt_1", created: 1739923300 });

      if (!expectedEvent) {
        expect(mocks.capturePostHogEvent).not.toHaveBeenCalled();
        return;
      }

      expect(mocks.capturePostHogEvent).toHaveBeenCalledTimes(1);
      expect(mocks.capturePostHogEvent).toHaveBeenCalledWith(
        "owner_1",
        expectedEvent,
        expect.objectContaining({ organization_id: "org_1", plan: expectedPlan }),
        { organizationId: "org_1" }
      );
    });

    test("refreshes the PostHog organization group's plan facts on every sync", async () => {
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 3, monthly: { responses: 1500 } },
        usageCycleAnchor: new Date(),
        stripe: { plan: "pro", subscriptionStatus: "active", interval: "monthly", lastSyncedEventId: null },
      });
      mocks.subscriptionsList.mockResolvedValue({ data: [buildActiveSubscription("scale", "active")] });

      await syncOrganizationBillingFromStripe("org_1", { id: "evt_1", created: 1739923300 });

      expect(mocks.groupIdentifyPostHog).toHaveBeenCalledTimes(1);
      // Exact object: every plan fact with its value and nothing else. The merge is additive, so the
      // signup-time `name` and `email_domain` must never be sent from here.
      expect(mocks.groupIdentifyPostHog).toHaveBeenCalledWith("organization", "org_1", {
        plan: "scale",
        billing_interval: "monthly",
        subscription_status: "active",
        has_payment_method: false,
      });
    });

    test("does not reject the sync when the owner lookup fails after persistence", async () => {
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 3, monthly: { responses: 1500 } },
        usageCycleAnchor: new Date(),
        stripe: { plan: "pro", subscriptionStatus: "active", interval: "monthly", lastSyncedEventId: null },
      });
      mocks.subscriptionsList.mockResolvedValue({ data: [] });
      mocks.prismaMembershipFindFirst.mockRejectedValue(new Error("db blip"));

      const result = await syncOrganizationBillingFromStripe("org_1", { id: "evt_1", created: 1739923300 });

      expect(result?.stripe?.plan).toBe("free");
      expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalled();
      expect(mocks.capturePostHogEvent).not.toHaveBeenCalled();
      expect(mocks.loggerError).toHaveBeenCalledWith(
        { error: expect.any(Error), organizationId: "org_1" },
        "Failed to emit subscription lifecycle event to PostHog"
      );
    });
  });

  test("getOrganizationBillingWithReadThroughSync returns cached billing when no stripe customer exists", async () => {
    const cachedBilling = {
      stripeCustomerId: null,
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date().toISOString(),
    };
    mocks.cacheWithCacheNullable.mockResolvedValue(cachedBilling);

    const result = await getOrganizationBillingWithReadThroughSync("org_1");

    expect(result).toEqual(cachedBilling);
    expect(mocks.prismaOrganizationBillingFindUnique).not.toHaveBeenCalled();
  });

  test("getOrganizationBillingWithReadThroughSync returns fresh cached billing without sync", async () => {
    const cachedBilling = {
      stripeCustomerId: "cus_1",
      stripe: { lastSyncedAt: new Date().toISOString() },
    };
    mocks.cacheWithCacheNullable.mockResolvedValue(cachedBilling);

    const result = await getOrganizationBillingWithReadThroughSync("org_1");

    expect(result).toEqual(cachedBilling);
    expect(mocks.prismaOrganizationBillingFindUnique).not.toHaveBeenCalled();
  });

  test("getOrganizationBillingWithReadThroughSync falls back to cached billing when sync fails", async () => {
    const cachedBilling = {
      stripeCustomerId: "cus_1",
      stripe: { lastSyncedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString() },
    };
    mocks.cacheWithCacheNullable.mockResolvedValue(cachedBilling);
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: { lastSyncedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString() },
    });
    mocks.subscriptionsList.mockRejectedValue(new Error("stripe down"));

    const result = await getOrganizationBillingWithReadThroughSync("org_1");

    expect(result).toEqual(cachedBilling);
    // The refresh runs in the background, so its failure is logged after the request returned.
    await vi.waitFor(() =>
      expect(mocks.loggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({ errName: "Error", organizationId: "org_1" }),
        "Failed to refresh billing snapshot from Stripe"
      )
    );
    expect(mocks.loggerWarn).not.toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.anything() }),
      expect.any(String)
    );
  });

  test("getOrganizationBillingWithReadThroughSync serves cached and skips sync when another process holds the lock", async () => {
    const cachedBilling = {
      stripeCustomerId: "cus_1",
      stripe: { lastSyncedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString() },
    };
    mocks.cacheWithCacheNullable.mockResolvedValue(cachedBilling);
    // Lock NOT acquired (another request/process is already syncing this org).
    mocks.cacheTryLock.mockResolvedValue({ ok: true, data: false });

    const result = await getOrganizationBillingWithReadThroughSync("org_1");

    expect(result).toEqual(cachedBilling);
    // Single-flight: no Stripe sync + no OrganizationBilling write happen in the loser.
    expect(mocks.subscriptionsList).not.toHaveBeenCalled();
    expect(mocks.prismaOrganizationBillingUpdate).not.toHaveBeenCalled();
    // Lock is scoped to this org so it can't gate a different tenant's sync; each holder writes its own token.
    expect(mocks.cacheTryLock).toHaveBeenCalledWith(
      "org:org_1:billing-sync-lock",
      expect.any(String),
      30_000
    );
    expect(mocks.cacheRunRedisOperation).not.toHaveBeenCalled();
  });

  test("getOrganizationBillingWithReadThroughSync gives the lock back once its sync settles", async () => {
    mocks.cacheWithCacheNullable.mockResolvedValue({
      stripeCustomerId: "cus_1",
      stripe: { lastSyncedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString() },
    });
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: { workspaces: 3, monthly: { responses: 1500 } },
      usageCycleAnchor: new Date(),
      stripe: { lastSyncedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString() },
    });
    mocks.subscriptionsList.mockRejectedValue(new Error("stripe down"));

    await getOrganizationBillingWithReadThroughSync("org_1");
    await vi.waitFor(() => expect(mocks.cacheRunRedisOperation).toHaveBeenCalledTimes(1));
  });

  test("getOrganizationBillingWithReadThroughSync serves cached and skips sync when the lock backend is unavailable", async () => {
    const cachedBilling = {
      stripeCustomerId: "cus_1",
      stripe: { lastSyncedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString() },
    };
    mocks.cacheWithCacheNullable.mockResolvedValue(cachedBilling);
    // Redis unavailable → tryLock returns an error Result; treat as "not acquired", serve cached.
    mocks.cacheTryLock.mockResolvedValue({ ok: false, error: { code: "RedisConnectionError" } });

    const result = await getOrganizationBillingWithReadThroughSync("org_1");

    expect(result).toEqual(cachedBilling);
    expect(mocks.subscriptionsList).not.toHaveBeenCalled();
    expect(mocks.prismaOrganizationBillingUpdate).not.toHaveBeenCalled();
  });

  test("getOrganizationBillingWithReadThroughSync serves a stale snapshot without waiting for its refresh (ENG-2040)", async () => {
    vi.useFakeTimers();
    try {
      const cachedBilling = {
        stripeCustomerId: "cus_1",
        stripe: { lastSyncedAt: new Date("2020-01-01T00:00:00.000Z").toISOString() },
      };
      mocks.cacheWithCacheNullable.mockResolvedValue(cachedBilling);
      // The refresh hangs on its first DB read, so only a caller that doesn't wait for it can return.
      mocks.prismaOrganizationBillingFindUnique.mockReturnValue(new Promise(() => {}));

      let result: unknown = "pending";
      void getOrganizationBillingWithReadThroughSync("org_1").then((value) => {
        result = value;
      });
      // Flush promise jobs only: no timer may fire, so a deadline-bound wait can't be what returns.
      await vi.advanceTimersByTimeAsync(0);

      expect(result).toEqual(cachedBilling);
      // The refresh still started in the background, and holds the lock until it settles.
      expect(mocks.prismaOrganizationBillingFindUnique).toHaveBeenCalled();
      expect(mocks.cacheRunRedisOperation).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test("getOrganizationBillingWithReadThroughSync serves the cached snapshot even when its refresh succeeds", async () => {
    const cachedBilling = {
      stripeCustomerId: "cus_1",
      stripe: { plan: "pro", lastSyncedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString() },
    };
    mocks.cacheWithCacheNullable.mockResolvedValue(cachedBilling);
    // The refresh finds the row and a customer with no subscription, so it syncs the org to hobby.
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: { workspaces: 3, monthly: { responses: 1500 } },
      usageCycleAnchor: new Date(),
      stripe: { plan: "pro", lastSyncedEventId: null },
    });
    mocks.subscriptionsList.mockResolvedValue({ data: [] });
    mocks.entitlementsList.mockResolvedValue({ data: [], has_more: false });

    const result = await getOrganizationBillingWithReadThroughSync("org_1");

    // The request gets the snapshot it read, not the synced one.
    expect(result).toBe(cachedBilling);
    // The refresh writes the synced plan and clears the cache, so the next read gets it.
    await vi.waitFor(() => expect(mocks.cacheDel).toHaveBeenCalledWith(["billing-cache-key"]));
    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith({
      where: { organizationId: "org_1" },
      data: expect.objectContaining({ stripe: expect.objectContaining({ plan: "free", catalog: "Q4_26" }) }),
    });
    await vi.waitFor(() => expect(mocks.cacheRunRedisOperation).toHaveBeenCalledTimes(1));
    expect(mocks.loggerWarn).not.toHaveBeenCalled();
  });

  test("getOrganizationBillingWithReadThroughSync bypasses Redis cache in self-hosted mode", async () => {
    mocks.isCloud = false;
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: null,
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: null,
    });

    const result = await getOrganizationBillingWithReadThroughSync("org_1");

    expect(mocks.cacheWithCacheNullable).not.toHaveBeenCalled();
    expect(result).toEqual({
      stripeCustomerId: null,
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: expect.any(Date),
    });
  });

  test("getOrganizationBillingWithReadThroughSync returns null when organization billing is missing", async () => {
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue(null);
    mocks.cacheWithCacheNullable.mockImplementation(async (fn: () => Promise<unknown>) => await fn());

    await expect(getOrganizationBillingWithReadThroughSync("org_1")).resolves.toBeNull();
  });

  test("findOrganizationIdByStripeCustomerId returns matching organization id", async () => {
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({ organizationId: "org_1" });

    const result = await findOrganizationIdByStripeCustomerId("cus_1");

    expect(result).toBe("org_1");
    expect(mocks.prismaOrganizationBillingFindUnique).toHaveBeenCalledWith({
      where: {
        stripeCustomerId: "cus_1",
      },
      select: { organizationId: true },
    });
  });

  test("ensureCloudStripeSetupForOrganization does nothing when cloud mode is disabled", async () => {
    mocks.isCloud = false;

    await ensureCloudStripeSetupForOrganization("org_1");

    expect(mocks.prismaOrganizationFindUnique).not.toHaveBeenCalled();
  });

  test("ensureCloudStripeSetupForOrganization creates customer, provisions hobby subscription, and syncs billing", async () => {
    mocks.prismaOrganizationFindUnique.mockResolvedValueOnce({
      id: "org_1",
      name: "Org 1",
    });
    mocks.prismaMembershipFindFirst.mockResolvedValue({
      user: { email: "owner@example.com", name: "Owner Name" },
    });
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_new",
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: {},
    });
    mocks.customersCreate.mockResolvedValue({ id: "cus_new" });
    mocks.subscriptionsList.mockResolvedValue({ data: [] });

    await ensureCloudStripeSetupForOrganization("org_1");

    expect(mocks.customersCreate).toHaveBeenCalledWith(
      {
        name: "Owner Name",
        email: "owner@example.com",
        metadata: { organizationId: "org_1", organizationName: "Org 1" },
      },
      { idempotencyKey: "ensure-customer-org_1" }
    );
    expect(mocks.subscriptionsCreate).toHaveBeenCalledWith(
      {
        customer: "cus_new",
        items: [{ price: "price_hobby_monthly", quantity: 1 }],
        metadata: { organizationId: "org_1" },
      },
      { idempotencyKey: "ensure-hobby-subscription-org_1-0" }
    );
    expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith({
      where: { organizationId: "org_1" },
      data: expect.objectContaining({
        stripeCustomerId: "cus_new",
        stripe: expect.objectContaining({
          plan: "free",
          catalog: "Q4_26",
          subscriptionStatus: null,
          subscriptionId: null,
        }),
      }),
    });
  });

  test("reconcileCloudStripeSubscriptionsForOrganization cancels hobby when paid subscription is active", async () => {
    mocks.getCloudPlanFromProduct.mockImplementation(
      (product: { metadata?: { formbricks_catalog_plan?: string } }) => {
        if (product.metadata?.formbricks_catalog_plan === "free") return "free";
        if (product.metadata?.formbricks_catalog_plan === "pro") return "pro";
        return "unknown";
      }
    );
    mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      limits: {
        workspaces: 3,
        monthly: {
          responses: 1500,
        },
      },
      usageCycleAnchor: new Date(),
      stripe: {},
    });
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        {
          id: "sub_hobby",
          created: 1739923100,
          status: "active",
          items: {
            data: [
              {
                price: {
                  metadata: {},
                  product: {
                    id: "prod_hobby",
                    metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "free" },
                  },
                },
              },
            ],
          },
        },
        {
          id: "sub_pro",
          created: 1739923200,
          status: "active",
          items: {
            data: [
              {
                price: {
                  metadata: {},
                  product: {
                    id: "prod_pro",
                    metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" },
                  },
                },
              },
            ],
          },
        },
      ],
    });

    await reconcileCloudStripeSubscriptionsForOrganization("org_1");

    expect(mocks.subscriptionsCancel).toHaveBeenCalledWith("sub_hobby", { prorate: false });
    expect(mocks.subscriptionsCreate).not.toHaveBeenCalled();
  });

  describe("syncOrganizationBillingFromStripeExclusively", () => {
    const storedBilling = {
      stripeCustomerId: "cus_1",
      limits: { workspaces: 3, monthly: { responses: 1500 } },
      usageCycleAnchor: new Date(),
      stripe: { plan: "pro", lastSyncedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString() },
    };

    beforeEach(() => {
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue(storedBilling);
    });

    test("syncs holding the organization's billing lock, and gives it back", async () => {
      await syncOrganizationBillingFromStripeExclusively("org_1");

      expect(mocks.cacheTryLock).toHaveBeenCalledWith(
        "org:org_1:billing-sync-lock",
        expect.any(String),
        30_000
      );
      expect(mocks.subscriptionsList).toHaveBeenCalled();
      expect(mocks.cacheRunRedisOperation).toHaveBeenCalledTimes(1);
    });

    test("gives the lock back when the sync fails", async () => {
      mocks.subscriptionsList.mockRejectedValue(new Error("stripe down"));

      await expect(syncOrganizationBillingFromStripeExclusively("org_1")).rejects.toThrow("stripe down");
      expect(mocks.cacheRunRedisOperation).toHaveBeenCalledTimes(1);
    });

    test("answers the stored snapshot without syncing while another holder has the lock", async () => {
      mocks.cacheTryLock.mockResolvedValue({ ok: true, data: false });

      const result = await syncOrganizationBillingFromStripeExclusively("org_1");

      expect(result?.stripe?.plan).toBe("pro");
      expect(mocks.subscriptionsList).not.toHaveBeenCalled();
      expect(mocks.prismaOrganizationBillingUpdate).not.toHaveBeenCalled();
      expect(mocks.cacheRunRedisOperation).not.toHaveBeenCalled();
    });

    test("syncs without the lock when Redis is unavailable", async () => {
      mocks.cacheTryLock.mockResolvedValue({ ok: false, error: { code: "RedisConnectionError" } });

      await syncOrganizationBillingFromStripeExclusively("org_1");

      expect(mocks.subscriptionsList).toHaveBeenCalled();
      expect(mocks.cacheRunRedisOperation).not.toHaveBeenCalled();
    });

    test("does nothing off Formbricks Cloud", async () => {
      mocks.isCloud = false;

      expect(await syncOrganizationBillingFromStripeExclusively("org_1")).toBeNull();
      expect(mocks.cacheTryLock).not.toHaveBeenCalled();
    });

    describe("for the Stripe webhook (wait, then sync anyway)", () => {
      const webhookOptions = {
        event: { id: "evt_1", created: 1739923200 },
        waitMs: 5_000,
        whenBusy: "syncUnlocked" as const,
      };

      beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "Date", "performance"] });
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      test("waits for the lock, then syncs holding it and gives it back", async () => {
        mocks.cacheTryLock
          .mockResolvedValueOnce({ ok: true, data: false })
          .mockResolvedValueOnce({ ok: true, data: true });

        const sync = syncOrganizationBillingFromStripeExclusively("org_1", webhookOptions);
        await vi.advanceTimersByTimeAsync(250);
        await sync;

        expect(mocks.cacheTryLock).toHaveBeenCalledTimes(2);
        expect(mocks.subscriptionsList).toHaveBeenCalled();
        expect(mocks.cacheRunRedisOperation).toHaveBeenCalledTimes(1);
        expect(mocks.loggerWarn).not.toHaveBeenCalledWith(
          expect.anything(),
          "Organization billing lock still busy; syncing from Stripe without it"
        );
      });

      test("syncs without the lock and logs at warn when it stays busy past the wait", async () => {
        mocks.cacheTryLock.mockResolvedValue({ ok: true, data: false });

        const sync = syncOrganizationBillingFromStripeExclusively("org_1", webhookOptions);
        await vi.advanceTimersByTimeAsync(5_000);
        await sync;

        expect(mocks.subscriptionsList).toHaveBeenCalled();
        expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalled();
        expect(mocks.cacheRunRedisOperation).not.toHaveBeenCalled();
        expect(mocks.loggerWarn).toHaveBeenCalledWith(
          { organizationId: "org_1", eventId: "evt_1", waitMs: 5_000 },
          "Organization billing lock still busy; syncing from Stripe without it"
        );
      });
    });
  });

  describe("addOptimisticBillingFeature", () => {
    test("adds the feature when it is not already present and preserves every other stripe field", async () => {
      const existingStripe = {
        plan: "pro",
        interval: "monthly",
        subscriptionStatus: "trialing",
        subscriptionId: "sub_123",
        hasPaymentMethod: false,
        features: ["existing-feature"],
        pendingChange: null,
        lastStripeEventCreatedAt: null,
        lastSyncedAt: "2024-01-01T00:00:00.000Z",
        lastSyncedEventId: null,
        trialEnd: "2024-02-01T00:00:00.000Z",
      };
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 3, monthly: { responses: 1500 } },
        usageCycleAnchor: new Date("2024-01-01"),
        stripe: existingStripe,
      });

      await addOptimisticBillingFeature("org_1", "ai-smart-tools");

      expect(mocks.prismaOrganizationBillingUpdate).toHaveBeenCalledWith({
        where: { organizationId: "org_1" },
        data: {
          stripe: {
            ...existingStripe,
            features: ["existing-feature", "ai-smart-tools"],
          },
        },
      });
      expect(mocks.cacheDel).toHaveBeenCalled();
    });

    test("is a no-op when the feature is already present", async () => {
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 3, monthly: { responses: 1500 } },
        usageCycleAnchor: new Date("2024-01-01"),
        stripe: {
          lastSyncedAt: "2024-01-01T00:00:00.000Z",
          features: ["ai-smart-tools", "contacts"],
        },
      });

      await addOptimisticBillingFeature("org_1", "ai-smart-tools");

      expect(mocks.prismaOrganizationBillingUpdate).not.toHaveBeenCalled();
      expect(mocks.cacheDel).not.toHaveBeenCalled();
    });

    test("is a no-op when no billing record exists", async () => {
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue(null);
      mocks.prismaOrganizationFindUnique.mockResolvedValue(null);

      await addOptimisticBillingFeature("org_1", "ai-smart-tools");

      expect(mocks.prismaOrganizationBillingUpdate).not.toHaveBeenCalled();
      expect(mocks.cacheDel).not.toHaveBeenCalled();
    });

    test("is a no-op when the billing snapshot has no stripe object", async () => {
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: null,
        limits: { workspaces: 3, monthly: { responses: 1500 } },
        usageCycleAnchor: new Date("2024-01-01"),
        stripe: null,
      });

      await addOptimisticBillingFeature("org_1", "ai-smart-tools");

      expect(mocks.prismaOrganizationBillingUpdate).not.toHaveBeenCalled();
      expect(mocks.cacheDel).not.toHaveBeenCalled();
    });
  });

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

  // A setup checkout that completed just now; finalization only accepts recent sessions (ENG-7090).
  const recentSetupCheckout = () => ({ id: "cs_1", created: Math.floor(Date.now() / 1000) - 60 });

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

    const result = await applySetupCheckoutUpgrade({ organizationId: "org_1", checkoutSessionId: "cs_1" });

    expect(result.targetPlan).toBe("pro");
    expect(result.mode).toBe("immediate");
    // Card is attached to the customer + subscription synchronously, before the charge.
    expect(mocks.customersUpdate).toHaveBeenCalledWith("cus_1", {
      invoice_settings: { default_payment_method: "pm_1" },
    });
    expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith("sub_1", {
      default_payment_method: "pm_1",
    });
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

      expect(mocks.customersUpdate).not.toHaveBeenCalledWith("cus_1", {
        invoice_settings: { default_payment_method: "pm_1" },
      });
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

  // ENG-3370: legacy plans are €0 EUR subscriptions; the catalog is USD-only. Stripe rejects a USD price
  // on a EUR subscription ("The price specified only supports `usd`…") and a second currency beside an
  // active one ("You cannot combine currencies…"), so moving off a legacy plan replaces the subscription.
  describe("legacy EUR subscriptions", () => {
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
          error: failure,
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
      mocks.subscriptionsList.mockImplementation((params: { status?: string }) =>
        Promise.resolve({
          data:
            params?.status === "incomplete"
              ? [stalePro]
              : [legacySubscription({ status: "canceled" }), stalePro, webhookHobby],
        })
      );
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
        mocks.subscriptionsList.mockImplementation((params: { status?: string }) =>
          Promise.resolve({
            data:
              params?.status === "incomplete"
                ? [stalePro]
                : [legacySubscription({ status: "canceled" }), stalePro, webhookHobby],
          })
        );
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

  describe("automatic tax (VAT)", () => {
    // Free and Pro are on the current catalog; Scale is a legacy plan.
    const planTags = (plan: "free" | "pro" | "scale") =>
      plan === "scale"
        ? { formbricks_plan: plan }
        : { formbricks_catalog: "Q4_26", formbricks_catalog_plan: plan };

    const planItem = (plan: "free" | "pro" | "scale", kind: "base" | "responses") => ({
      id: `si_${plan}_${kind}`,
      current_period_end: 1742515200,
      price: {
        id: `price_${plan}_${kind === "base" ? "monthly" : "responses"}`,
        metadata: { ...planTags(plan), formbricks_price_kind: kind, formbricks_interval: "monthly" },
        product: { id: `prod_${plan}`, metadata: planTags(plan), active: true },
        recurring: { usage_type: kind === "base" ? "licensed" : "metered", interval: "month" },
      },
    });

    const mockActiveSubscription = (
      plan: "free" | "pro" | "scale",
      overrides: Record<string, unknown> = {}
    ): void => {
      mocks.getCloudPlanFromProduct.mockImplementation((product: { id?: string } | string) => {
        const productId = typeof product === "string" ? product : product.id;
        if (productId === "prod_scale") return "scale";
        return productId === "prod_free" ? "free" : "pro";
      });
      mocks.subscriptionsList.mockResolvedValue({
        data: [
          {
            id: "sub_1",
            status: "active",
            billing_cycle_anchor: 1739923200,
            cancel_at_period_end: false,
            schedule: null,
            automatic_tax: { enabled: false },
            items: {
              data:
                plan === "free"
                  ? [planItem(plan, "base")]
                  : [planItem(plan, "base"), planItem(plan, "responses")],
            },
            ...overrides,
          },
        ],
      });
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 3, monthly: { responses: 1500 } },
        usageCycleAnchor: new Date(),
        stripe: { subscriptionId: "sub_1", plan, interval: "monthly", hasPaymentMethod: true },
      });
    };

    const mockCustomerTaxStatus = (status: string) => {
      mocks.customersRetrieve.mockResolvedValue({
        id: "cus_1",
        deleted: false,
        invoice_settings: { default_payment_method: "pm_1" },
        tax: { automatic_tax: status },
      });
    };

    test("the paid-plan checkout charges tax", async () => {
      mocks.checkoutSessionsCreate.mockResolvedValue({ url: "https://checkout.stripe.test/session" });

      await createPaidPlanCheckoutSession({
        organizationId: "org_1",
        customerId: "cus_1",
        plan: "pro",
        interval: "monthly",
      });

      expect(mocks.checkoutSessionsCreate).toHaveBeenCalledWith(
        expect.objectContaining({ automatic_tax: { enabled: true } })
      );
    });

    test("an upgrade turns tax on before changing items, so the upgrade invoice carries it", async () => {
      mockActiveSubscription("free");
      mockCustomerTaxStatus("supported");

      await switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      });

      expect(mocks.customersRetrieve).toHaveBeenCalledWith("cus_1", { expand: ["tax"] });
      const updates = mocks.subscriptionsUpdate.mock.calls;
      expect(updates[0]).toEqual(["sub_1", { automatic_tax: { enabled: true } }]);
      // automatic_tax is not a pending-update attribute, so the item change must not carry it.
      const itemChange = updates.find(([, params]) => params.payment_behavior === "pending_if_incomplete");
      expect(itemChange?.[1]).not.toHaveProperty("automatic_tax");
    });

    test("an upgrade is refused before any change when Stripe cannot locate the customer", async () => {
      mockActiveSubscription("free", { cancel_at_period_end: true });
      mockCustomerTaxStatus("unrecognized_location");

      await expect(
        switchOrganizationToCloudPlan({
          organizationId: "org_1",
          customerId: "cus_1",
          targetPlan: "pro",
          targetInterval: "monthly",
        })
      ).rejects.toThrow("tax_location_required");

      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    });

    test("a trial conversion is refused before charging when Stripe cannot locate the customer", async () => {
      mockActiveSubscription("pro", { status: "trialing", default_payment_method: "pm_1" });
      mockCustomerTaxStatus("unrecognized_location");

      await expect(
        switchOrganizationToCloudPlan({
          organizationId: "org_1",
          customerId: "cus_1",
          targetPlan: "pro",
          targetInterval: "monthly",
        })
      ).rejects.toThrow("tax_location_required");

      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    });

    test("a located customer Stripe charges no tax for still gets automatic tax", async () => {
      mockActiveSubscription("free");
      mockCustomerTaxStatus("not_collecting");

      await switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      });

      expect(mocks.subscriptionsUpdate.mock.calls[0]).toEqual([
        "sub_1",
        { automatic_tax: { enabled: true } },
      ]);
    });

    test("a scheduled paid downgrade is refused before touching the subscription or its schedule", async () => {
      mockActiveSubscription("scale", { cancel_at_period_end: true });
      mockCustomerTaxStatus("unrecognized_location");

      await expect(
        switchOrganizationToCloudPlan({
          organizationId: "org_1",
          customerId: "cus_1",
          targetPlan: "pro",
          targetInterval: "monthly",
        })
      ).rejects.toThrow("tax_location_required");

      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
      expect(mocks.subscriptionSchedulesCreate).not.toHaveBeenCalled();
      expect(mocks.subscriptionSchedulesUpdate).not.toHaveBeenCalled();
    });

    test("a scheduled downgrade to Free does not need a tax location", async () => {
      mockActiveSubscription("pro");
      mockCustomerTaxStatus("unrecognized_location");

      await switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "free",
        targetInterval: "monthly",
      });

      const [, scheduleParams] = mocks.subscriptionSchedulesUpdate.mock.calls[0];
      for (const phase of scheduleParams.phases) {
        expect(phase).not.toHaveProperty("automatic_tax");
      }
    });

    test("an upgrade does not touch tax that is already on", async () => {
      mockActiveSubscription("free", { automatic_tax: { enabled: true } });
      mockCustomerTaxStatus("supported");

      await switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      });

      for (const [, params] of mocks.subscriptionsUpdate.mock.calls) {
        expect(params).not.toHaveProperty("automatic_tax");
      }
    });

    test("a scheduled downgrade keeps tax on in both phases", async () => {
      mockActiveSubscription("scale", { automatic_tax: { enabled: true } });

      await switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      });

      const [, scheduleParams] = mocks.subscriptionSchedulesUpdate.mock.calls[0];
      expect(scheduleParams.phases).toHaveLength(2);
      for (const phase of scheduleParams.phases) {
        expect(phase.automatic_tax).toEqual({ enabled: true });
      }
    });

    test("a failed tax lookup leaves a scheduled change's subscription untouched", async () => {
      mockActiveSubscription("scale", { cancel_at_period_end: true });
      mocks.customersRetrieve.mockRejectedValue(new Error("Stripe unavailable"));

      await expect(
        switchOrganizationToCloudPlan({
          organizationId: "org_1",
          customerId: "cus_1",
          targetPlan: "pro",
          targetInterval: "monthly",
        })
      ).rejects.toThrow("Stripe unavailable");

      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
      expect(mocks.subscriptionSchedulesCreate).not.toHaveBeenCalled();
    });

    describe("an intent's idempotency key", () => {
      const stripeOptions = (mock: { mock: { calls: unknown[][] } }, argIndex: number) =>
        mock.mock.calls.map((call) => call[argIndex]);

      test("goes with every write of an immediate upgrade, one key per step", async () => {
        mockActiveSubscription("free", { cancel_at_period_end: true });
        mockCustomerTaxStatus("supported");

        await switchOrganizationToCloudPlan({
          organizationId: "org_1",
          customerId: "cus_1",
          targetPlan: "pro",
          targetInterval: "monthly",
          idempotencyKey: "intent-1",
        });

        const keys = stripeOptions(mocks.subscriptionsUpdate, 2).map(
          (options) => (options as { idempotencyKey: string }).idempotencyKey
        );
        expect(keys).toEqual([
          "intent-1:prepare-subscription",
          "intent-1:subscription-items",
          "intent-1:clear-cancel-at-period-end",
        ]);
      });

      test("goes with the schedule writes of a scheduled downgrade", async () => {
        mockActiveSubscription("scale");
        mockCustomerTaxStatus("supported");

        await switchOrganizationToCloudPlan({
          organizationId: "org_1",
          customerId: "cus_1",
          targetPlan: "pro",
          targetInterval: "monthly",
          idempotencyKey: "intent-1",
        });

        expect(mocks.subscriptionSchedulesCreate).toHaveBeenCalledWith(
          { from_subscription: "sub_1" },
          { idempotencyKey: "intent-1:create-schedule" }
        );
        expect(mocks.subscriptionSchedulesUpdate).toHaveBeenCalledWith("sched_new", expect.any(Object), {
          idempotencyKey: "intent-1:update-schedule",
        });
      });

      test("leaves every write as it was without one", async () => {
        mockActiveSubscription("free", { cancel_at_period_end: true });
        mockCustomerTaxStatus("supported");

        await switchOrganizationToCloudPlan({
          organizationId: "org_1",
          customerId: "cus_1",
          targetPlan: "pro",
          targetInterval: "monthly",
        });

        expect(mocks.subscriptionsUpdate.mock.calls.every((call) => call.length === 2)).toBe(true);
      });

      test("goes with the paid-plan Checkout Session", async () => {
        mocks.checkoutSessionsCreate.mockResolvedValue({ url: "https://checkout.stripe.test/session" });

        await createPaidPlanCheckoutSession({
          organizationId: "org_1",
          customerId: "cus_1",
          plan: "pro",
          interval: "monthly",
          idempotencyKey: "intent-1",
        });

        expect(mocks.checkoutSessionsCreate).toHaveBeenCalledWith(expect.any(Object), {
          idempotencyKey: "intent-1:checkout-session",
        });
      });
    });

    test("the upgrade preview includes the tax the upgrade will charge", async () => {
      mockActiveSubscription("free");
      mockCustomerTaxStatus("supported");

      await previewImmediateUpgradeCharge({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan: "pro",
        targetInterval: "monthly",
      });

      expect(mocks.invoicesCreatePreview).toHaveBeenCalledWith(
        expect.objectContaining({ automatic_tax: { enabled: true } })
      );
    });
  });

  describe("legacy plans moving to the current catalog", () => {
    const legacyItem = (plan: "hobby" | "pro" | "scale", kind: "base" | "responses") => ({
      id: `si_legacy_${plan}_${kind}`,
      current_period_end: 1742515200,
      price: {
        id: `price_legacy_${plan}_${kind}`,
        metadata: { formbricks_plan: plan, formbricks_price_kind: kind, formbricks_interval: "monthly" },
        product: { id: `prod_legacy_${plan}`, metadata: { formbricks_plan: plan }, active: true },
        recurring: { usage_type: kind === "base" ? "licensed" : "metered", interval: "month" },
      },
    });

    const mockLegacySubscription = (plan: "hobby" | "pro" | "scale"): void => {
      mocks.getCloudPlanFromProduct.mockImplementation(
        (product: { metadata?: { formbricks_plan?: string; formbricks_catalog_plan?: string } }) =>
          product.metadata?.formbricks_catalog_plan ?? product.metadata?.formbricks_plan ?? "unknown"
      );
      mocks.subscriptionsList.mockResolvedValue({
        data: [
          {
            id: "sub_legacy",
            status: "active",
            currency: "usd",
            billing_cycle_anchor: 1739923200,
            cancel_at_period_end: false,
            schedule: null,
            automatic_tax: { enabled: true },
            items: {
              data:
                plan === "hobby"
                  ? [legacyItem(plan, "base")]
                  : [legacyItem(plan, "base"), legacyItem(plan, "responses")],
            },
          },
        ],
      });
      mocks.prismaOrganizationBillingFindUnique.mockResolvedValue({
        stripeCustomerId: "cus_1",
        limits: { workspaces: 3, monthly: { responses: 2000 } },
        usageCycleAnchor: new Date(),
        stripe: {
          subscriptionId: "sub_legacy",
          plan,
          catalog: null,
          interval: "monthly",
          hasPaymentMethod: true,
        },
      });
      mocks.customersRetrieve.mockResolvedValue({
        id: "cus_1",
        deleted: false,
        invoice_settings: { default_payment_method: "pm_1" },
        tax: { automatic_tax: "supported" },
      });
    };

    const switchTo = (targetPlan: "free" | "pro") =>
      switchOrganizationToCloudPlan({
        organizationId: "org_1",
        customerId: "cus_1",
        targetPlan,
        targetInterval: "monthly",
      });

    test("old Pro moves to Pro right away", async () => {
      mockLegacySubscription("pro");

      const result = await switchTo("pro");

      expect(result).toMatchObject({ mode: "immediate", pendingChange: null });
      expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(
        "sub_legacy",
        expect.objectContaining({
          items: [
            { id: "si_legacy_pro_base", deleted: true },
            { id: "si_legacy_pro_responses", deleted: true },
            { price: "price_pro_monthly", quantity: 1 },
            { price: "price_pro_responses" },
          ],
        })
      );
      expect(mocks.subscriptionSchedulesCreate).not.toHaveBeenCalled();
    });

    test("Hobby choosing Free keeps its plan", async () => {
      mockLegacySubscription("hobby");

      const result = await switchTo("free");

      expect(result).toEqual({
        mode: "immediate",
        pendingChange: null,
        clientSecret: null,
        requiresAction: false,
      });
      expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
      expect(mocks.subscriptionSchedulesCreate).not.toHaveBeenCalled();
    });

    test("Scale moving to Pro waits for the end of the period", async () => {
      mockLegacySubscription("scale");

      const result = await switchTo("pro");

      expect(result.mode).toBe("scheduled");
      expect(result.pendingChange).toMatchObject({ targetPlan: "pro", targetInterval: "monthly" });
      expect(mocks.subscriptionSchedulesCreate).toHaveBeenCalledWith({ from_subscription: "sub_legacy" });
    });

    test("old Pro moving to Free waits for the end of the period", async () => {
      mockLegacySubscription("pro");

      const result = await switchTo("free");

      expect(result.mode).toBe("scheduled");
      expect(result.pendingChange).toMatchObject({ targetPlan: "free" });
    });

    test("the billing sync records a legacy plan without a catalog", async () => {
      mockLegacySubscription("scale");
      mocks.entitlementsList.mockResolvedValue({ data: [], has_more: false });

      const result = await syncOrganizationBillingFromStripe("org_1");

      expect(result?.stripe).toMatchObject({ plan: "scale", catalog: null });
    });

    test("the billing sync records the catalog of a current plan", async () => {
      mockLegacySubscription("scale");
      mocks.subscriptionsList.mockResolvedValue({
        data: [
          {
            id: "sub_pro",
            status: "active",
            billing_cycle_anchor: 1739923200,
            items: {
              data: [
                {
                  price: {
                    id: "price_pro_monthly",
                    metadata: { formbricks_price_kind: "base", formbricks_interval: "monthly" },
                    product: {
                      id: "prod_pro",
                      metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" },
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

      const result = await syncOrganizationBillingFromStripe("org_1");

      expect(result?.stripe).toMatchObject({ plan: "pro", catalog: "Q4_26" });
    });
  });
});
