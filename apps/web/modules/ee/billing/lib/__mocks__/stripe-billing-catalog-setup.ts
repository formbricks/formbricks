import { vi } from "vitest";

vi.mock("server-only", () => ({}));

export const TEST_TIMEOUT_MS = 15_000;

const mocks = vi.hoisted(() => ({
  pricesList: vi.fn(),
  cacheWithCache: vi.fn(),
  loggerError: vi.fn(),
  loggerWarn: vi.fn(),
}));

vi.mock("@formbricks/logger", () => ({
  logger: { error: mocks.loggerError, warn: mocks.loggerWarn },
}));

vi.mock("../stripe-client", () => ({
  stripeClient: {
    prices: {
      list: mocks.pricesList,
    },
  },
}));

const cacheStore = vi.hoisted(() => new Map<string, unknown>());

vi.mock("@/lib/cache", () => ({
  cache: {
    withCache: mocks.cacheWithCache,
  },
}));

export const RESPONSE_PRICE_TIERS = [
  { flat_amount: null, flat_amount_decimal: null, unit_amount: 0, unit_amount_decimal: "0", up_to: 2000 },
  { flat_amount: null, flat_amount_decimal: null, unit_amount: 8, unit_amount_decimal: "8", up_to: 5000 },
  { flat_amount: null, flat_amount_decimal: null, unit_amount: 2, unit_amount_decimal: "2", up_to: null },
];

export const EXPECTED_RESPONSE_OVERAGE = {
  currency: "usd",
  tiers: [
    { firstUnit: 0, lastUnit: 2000, perUnitCents: 0 },
    { firstUnit: 2001, lastUnit: 5000, perUnitCents: 8 },
    { firstUnit: 5001, lastUnit: null, perUnitCents: 2 },
  ],
};

export const createPrice = ({
  id,
  plan,
  kind,
  interval,
  tiersMode = "graduated",
  created = 1_700_000_000,
  tagged = true,
  meter = null,
}: {
  id: string;
  plan: "free" | "pro" | "contract" | "pro_license";
  kind: "base" | "responses";
  interval: "monthly" | "yearly";
  tiersMode?: "graduated" | "volume";
  created?: number;
  // false omits formbricks_price_kind, so getPriceKind classifies it via the usage_type fallback.
  tagged?: boolean;
  meter?: string | null;
}) => ({
  id,
  active: true,
  created,
  currency: "usd",
  unit_amount: kind === "responses" ? 0 : interval === "monthly" ? 1000 : 10000,
  ...(kind === "responses" ? { tiers: RESPONSE_PRICE_TIERS, tiers_mode: tiersMode } : {}),
  metadata: {
    formbricks_catalog: "Q4_26",
    formbricks_catalog_plan: plan,
    ...(tagged ? { formbricks_price_kind: kind } : {}),
    formbricks_interval: interval,
  },
  recurring: {
    usage_type: kind === "base" ? "licensed" : "metered",
    interval: interval === "monthly" ? "month" : "year",
    meter: kind === "base" ? null : meter,
  },
  product: {
    id: `prod_q4_26_${plan}`,
    active: true,
    metadata: {
      formbricks_catalog: "Q4_26",
      formbricks_catalog_plan: plan,
    },
  },
});

// The standard catalog minus the Pro responses price, so a test can supply its own Pro candidates.
export const catalogWithProResponses = (proResponsePrices: ReturnType<typeof createPrice>[]) => [
  createPrice({ id: "price_free_monthly", plan: "free", kind: "base", interval: "monthly" }),
  createPrice({ id: "price_pro_monthly", plan: "pro", kind: "base", interval: "monthly" }),
  createPrice({ id: "price_pro_yearly", plan: "pro", kind: "base", interval: "yearly" }),
  ...proResponsePrices,
];

export const resetStripeBillingCatalogMocks = () => {
  vi.clearAllMocks();
  vi.resetModules();
  cacheStore.clear();

  mocks.cacheWithCache.mockImplementation(async (fn: () => Promise<unknown>, key: string) => {
    if (cacheStore.has(key)) {
      return cacheStore.get(key);
    }

    const value = await fn();
    cacheStore.set(key, value);
    return value;
  });
};

export { cacheStore, mocks };
