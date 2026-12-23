import { prisma } from "@/lib/__mocks__/database";
import type Stripe from "stripe";
import { beforeEach, vi } from "vitest";

vi.mock("server-only", () => ({}));

type TStripeWrite = (
  id: string,
  params: Record<string, unknown>,
  options?: Stripe.RequestOptions
) => Promise<unknown>;

const serviceMocks = vi.hoisted(() => ({
  isCloud: true,
  getBillingCacheKey: vi.fn(),
  getBillingSyncLockKey: vi.fn(),
  getCustomCacheKey: vi.fn(),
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
  subscriptionsUpdate: vi.fn<TStripeWrite>(),
  subscriptionSchedulesCreate: vi.fn(),
  subscriptionSchedulesRetrieve: vi.fn(),
  subscriptionSchedulesUpdate: vi.fn(),
  subscriptionSchedulesRelease: vi.fn<TStripeWrite>(),
  subscriptionSchedulesList: vi.fn(),
  pricesList: vi.fn(),
  pricesRetrieve: vi.fn<(priceId: string) => Promise<unknown>>(),
  entitlementsList: vi.fn(),
  customersList: vi.fn(),
  customersRetrieve: vi.fn(),
  customersUpdate: vi.fn<TStripeWrite>(),
  loggerInfo: vi.fn(),
  loggerError: vi.fn(),
  capturePostHogEvent: vi.fn(),
  groupIdentifyPostHog: vi.fn(),
}));

const partial = { partial: true, deep: true } as const;
const mocks = {
  ...serviceMocks,
  prismaOrganizationFindUnique: vi.mocked(prisma.organization.findUnique, partial),
  prismaOrganizationBillingFindUnique: vi.mocked(prisma.organizationBilling.findUnique, partial),
  prismaOrganizationBillingCreate: vi.mocked(prisma.organizationBilling.create, partial),
  prismaOrganizationBillingUpsert: vi.mocked(prisma.organizationBilling.upsert),
  prismaOrganizationBillingUpdate: vi.mocked(prisma.organizationBilling.update),
  prismaOrganizationSetupCheckoutCreate: vi.mocked(prisma.organizationSetupCheckout.create, partial),
  prismaOrganizationSetupCheckoutDeleteMany: vi.mocked(prisma.organizationSetupCheckout.deleteMany),
  prismaOrganizationSetupCheckoutFindUnique: vi.mocked(prisma.organizationSetupCheckout.findUnique, partial),
  prismaOrganizationSetupCheckoutUpdate: vi.mocked(prisma.organizationSetupCheckout.update),
  prismaMembershipFindFirst: vi.mocked(
    prisma.membership.findFirst<{ select: { user: { select: { id: true; email: true; name: true } } } }>,
    partial
  ),
};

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

vi.mock("../stripe-plan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../stripe-plan")>();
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

vi.mock("../stripe-client", () => ({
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

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isCloud = true;
  mocks.getBillingCacheKey.mockReturnValue("billing-cache-key");
  mocks.getBillingSyncLockKey.mockImplementation(
    (organizationId: string) => `org:${organizationId}:billing-sync-lock`
  );
  mocks.getCustomCacheKey.mockImplementation((namespace: string, identifier: string, subresource?: string) =>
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

// A setup checkout that completed just now; finalization only accepts recent sessions (ENG-7090).
const recentSetupCheckout = () => ({ id: "cs_1", created: Math.floor(Date.now() / 1000) - 60 });

export { mocks, recentSetupCheckout };
