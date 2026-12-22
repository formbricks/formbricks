import {
  EXPECTED_RESPONSE_OVERAGE,
  RESPONSE_PRICE_TIERS,
  TEST_TIMEOUT_MS,
  cacheStore,
  catalogWithProResponses,
  createPrice,
  mocks,
} from "./__mocks__/stripe-billing-catalog-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";

// A metered workflow-run price (ENG-1936). No Q4_26 plan has one today; the loader still reads it on Pro. Its metadata kind is what keeps it from being
// misread as "responses" by the usage_type fallback.
const createWorkflowRunsPrice = (id: string) => ({
  id,
  active: true,
  currency: "usd",
  unit_amount: 0,
  tiers: RESPONSE_PRICE_TIERS,
  tiers_mode: "graduated",
  metadata: {
    formbricks_catalog: "Q4_26",
    formbricks_catalog_plan: "pro",
    formbricks_price_kind: "workflow_runs",
    formbricks_interval: "monthly",
  },
  recurring: { usage_type: "metered", interval: "month" },
  product: {
    id: "prod_q4_26_pro",
    active: true,
    metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" },
  },
});

// The Pro add-on for extra workspaces (ENG-7576): billed per unit, on its own Q4_26 product.
const createWorkspacePrice = ({
  id,
  interval,
  unitAmount,
}: {
  id: string;
  interval: "monthly" | "yearly";
  unitAmount: number;
}) => ({
  id,
  active: true,
  created: 1_700_000_000,
  currency: "usd",
  unit_amount: unitAmount,
  metadata: {
    formbricks_catalog: "Q4_26",
    formbricks_catalog_plan: "pro",
    formbricks_price_kind: "workspaces",
    formbricks_interval: interval,
  },
  recurring: { usage_type: "licensed", interval: interval === "monthly" ? "month" : "year", meter: null },
  product: {
    id: "prod_q4_26_pro_workspace",
    active: true,
    metadata: { formbricks_catalog: "Q4_26", formbricks_catalog_plan: "pro" },
  },
});

// A base price of a product from before the Q4_26 catalog, tagged only with formbricks_plan.
const createLegacyPrice = ({
  id,
  plan,
  interval,
}: {
  id: string;
  plan: "hobby" | "pro" | "scale";
  interval: "monthly" | "yearly";
}) => ({
  id,
  active: true,
  created: 1_700_000_000,
  currency: "usd",
  unit_amount: 8900,
  metadata: { formbricks_plan: plan, formbricks_price_kind: "base", formbricks_interval: interval },
  recurring: { usage_type: "licensed", interval: interval === "monthly" ? "month" : "year", meter: null },
  product: { id: `prod_${plan}`, active: true, metadata: { formbricks_plan: plan } },
});

const STANDARD_CATALOG_PRICES = [
  createPrice({ id: "price_free_monthly", plan: "free", kind: "base", interval: "monthly" }),
  createPrice({ id: "price_pro_monthly", plan: "pro", kind: "base", interval: "monthly" }),
  createPrice({ id: "price_pro_yearly", plan: "pro", kind: "base", interval: "yearly" }),
  createPrice({ id: "price_pro_responses", plan: "pro", kind: "responses", interval: "monthly" }),
];

describe("stripe-billing-catalog", () => {
  beforeEach(() => {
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
  });

  test(
    "sells Free and Pro of the Q4_26 catalog",
    async () => {
      mocks.pricesList.mockResolvedValue({ data: STANDARD_CATALOG_PRICES, has_more: false });

      const { getCatalogItemsForPlan, getStripeBillingCatalogDisplay } =
        await import("./stripe-billing-catalog");

      await expect(getCatalogItemsForPlan("free", "monthly")).resolves.toEqual([
        { price: "price_free_monthly", quantity: 1 },
      ]);
      // Free is monthly only: a yearly request reads the monthly item.
      await expect(getCatalogItemsForPlan("free", "yearly")).resolves.toEqual([
        { price: "price_free_monthly", quantity: 1 },
      ]);
      // Extra responses on Pro are metered on the responses price; the workspace add-on is not bought here.
      await expect(getCatalogItemsForPlan("pro", "yearly")).resolves.toEqual([
        { price: "price_pro_yearly", quantity: 1 },
        { price: "price_pro_responses" },
      ]);
      await expect(getStripeBillingCatalogDisplay()).resolves.toEqual({
        free: {
          monthly: {
            plan: "free",
            interval: "monthly",
            currency: "usd",
            unitAmount: 1000,
            responseOverage: null,
            workflowRunsIncluded: null,
            workflowRunsOverage: null,
            workspacePrice: null,
          },
        },
        pro: {
          monthly: {
            plan: "pro",
            interval: "monthly",
            currency: "usd",
            unitAmount: 1000,
            responseOverage: EXPECTED_RESPONSE_OVERAGE,
            workflowRunsIncluded: null,
            workflowRunsOverage: null,
            workspacePrice: null,
          },
          yearly: {
            plan: "pro",
            interval: "yearly",
            currency: "usd",
            unitAmount: 10000,
            responseOverage: EXPECTED_RESPONSE_OVERAGE,
            workflowRunsIncluded: null,
            workflowRunsOverage: null,
            workspacePrice: null,
          },
        },
      });
    },
    TEST_TIMEOUT_MS
  );

  test(
    "reads the Pro workspace add-on per interval from the workspaces price kind",
    async () => {
      mocks.pricesList.mockResolvedValue({
        data: [
          ...STANDARD_CATALOG_PRICES,
          createWorkspacePrice({ id: "price_pro_workspace_monthly", interval: "monthly", unitAmount: 4900 }),
          createWorkspacePrice({ id: "price_pro_workspace_yearly", interval: "yearly", unitAmount: 58800 }),
        ],
        has_more: false,
      });

      const { getCatalogItemForPlan, getCatalogItemsForPlan, getStripeBillingCatalogDisplay } =
        await import("./stripe-billing-catalog");

      expect((await getCatalogItemForPlan("pro", "monthly")).workspacePrice?.id).toBe(
        "price_pro_workspace_monthly"
      );
      expect((await getCatalogItemForPlan("pro", "yearly")).workspacePrice?.id).toBe(
        "price_pro_workspace_yearly"
      );
      expect((await getCatalogItemForPlan("free", "monthly")).workspacePrice).toBeNull();
      // A plan change never adds the add-on: its quantity is the customer's to set (ENG-7576).
      await expect(getCatalogItemsForPlan("pro", "monthly")).resolves.toEqual([
        { price: "price_pro_monthly", quantity: 1 },
        { price: "price_pro_responses" },
      ]);
      const display = await getStripeBillingCatalogDisplay();
      expect(display.pro.yearly.workspacePrice).toEqual({ currency: "usd", unitAmount: 58800 });
    },
    TEST_TIMEOUT_MS
  );

  test(
    "does not sell legacy products, the contract marker, the Pro license or another catalog",
    async () => {
      mocks.pricesList.mockResolvedValue({
        data: [
          ...STANDARD_CATALOG_PRICES,
          // Old Pro, tagged the old way: it must not collide with the new Pro.
          createLegacyPrice({ id: "price_legacy_pro_monthly", plan: "pro", interval: "monthly" }),
          createLegacyPrice({ id: "price_legacy_hobby_monthly", plan: "hobby", interval: "monthly" }),
          createPrice({ id: "price_contract_monthly", plan: "contract", kind: "base", interval: "monthly" }),
          createPrice({
            id: "price_pro_license_yearly",
            plan: "pro_license",
            kind: "base",
            interval: "yearly",
          }),
          {
            ...createPrice({ id: "price_next_pro_monthly", plan: "pro", kind: "base", interval: "monthly" }),
            metadata: {
              formbricks_catalog: "Q1_27",
              formbricks_catalog_plan: "pro",
              formbricks_price_kind: "base",
            },
            product: {
              id: "prod_next_pro",
              active: true,
              metadata: { formbricks_catalog: "Q1_27", formbricks_catalog_plan: "pro" },
            },
          },
        ],
        has_more: false,
      });

      const { getCatalogItemsForPlan } = await import("./stripe-billing-catalog");

      await expect(getCatalogItemsForPlan("pro", "monthly")).resolves.toEqual([
        { price: "price_pro_monthly", quantity: 1 },
        { price: "price_pro_responses" },
      ]);
      await expect(getCatalogItemsForPlan("free", "monthly")).resolves.toEqual([
        { price: "price_free_monthly", quantity: 1 },
      ]);
    },
    TEST_TIMEOUT_MS
  );

  test(
    "fails loudly when the Q4_26 catalog is missing, even with legacy prices active",
    async () => {
      mocks.pricesList.mockResolvedValue({
        data: [
          createLegacyPrice({ id: "price_legacy_hobby_monthly", plan: "hobby", interval: "monthly" }),
          createLegacyPrice({ id: "price_legacy_pro_monthly", plan: "pro", interval: "monthly" }),
        ],
        has_more: false,
      });

      const { getCatalogItemsForPlan } = await import("./stripe-billing-catalog");

      await expect(getCatalogItemsForPlan("pro", "monthly")).rejects.toThrow(
        "No active Stripe billing catalog prices found"
      );
    },
    TEST_TIMEOUT_MS
  );

  test(
    "omits responseOverage for volume-mode response prices",
    async () => {
      mocks.pricesList.mockResolvedValue({
        data: catalogWithProResponses([
          createPrice({
            id: "price_pro_responses",
            plan: "pro",
            kind: "responses",
            interval: "monthly",
            tiersMode: "volume",
          }),
        ]),
        has_more: false,
      });

      const { getStripeBillingCatalogDisplay } = await import("./stripe-billing-catalog");
      const display = await getStripeBillingCatalogDisplay();

      expect(display.pro.monthly.responseOverage).toBeNull();
    },
    TEST_TIMEOUT_MS
  );

  test(
    "provisions a workflow_runs metered price as its own line item without colliding with responses",
    async () => {
      // A second metered price, tagged workflow_runs (ENG-1936). getPriceKind classifies it by its metadata
      // kind rather than the usage_type=metered fallback, so it does NOT produce a second match for
      // pro/responses/monthly (which would throw "found 2"), and it is added as its own metered line item.
      mocks.pricesList.mockResolvedValue({
        data: [...STANDARD_CATALOG_PRICES, createWorkflowRunsPrice("price_pro_workflow_runs")],
        has_more: false,
      });

      const { getCatalogItemsForPlan } = await import("./stripe-billing-catalog");

      await expect(getCatalogItemsForPlan("pro", "monthly")).resolves.toEqual([
        { price: "price_pro_monthly", quantity: 1 },
        { price: "price_pro_responses" },
        { price: "price_pro_workflow_runs" },
      ]);
    },
    TEST_TIMEOUT_MS
  );

  test(
    "rejects catalog construction when a plan has ambiguous (duplicate) workflow_runs prices",
    async () => {
      mocks.pricesList.mockResolvedValue({
        data: [
          ...STANDARD_CATALOG_PRICES,
          createWorkflowRunsPrice("price_pro_workflow_runs_a"),
          createWorkflowRunsPrice("price_pro_workflow_runs_b"),
        ],
        has_more: false,
      });

      const { getCatalogItemsForPlan } = await import("./stripe-billing-catalog");

      await expect(getCatalogItemsForPlan("pro", "monthly")).rejects.toThrow(
        "Expected at most one Stripe price for pro/workflow_runs/monthly, but found 2"
      );
    },
    TEST_TIMEOUT_MS
  );

  test(
    "exposes the included workflow-run volume from the price's free first tier (single source of truth)",
    async () => {
      mocks.pricesList.mockResolvedValue({
        data: [...STANDARD_CATALOG_PRICES, createWorkflowRunsPrice("price_pro_workflow_runs")],
        has_more: false,
      });

      const { getStripeBillingCatalogDisplay } = await import("./stripe-billing-catalog");
      const display = await getStripeBillingCatalogDisplay();

      expect(display.pro.monthly.workflowRunsIncluded).toBe(2000);
      expect(display.pro.yearly.workflowRunsIncluded).toBe(2000);
      expect(display.free.monthly.workflowRunsIncluded).toBeNull();
      expect(display.pro.monthly.workflowRunsOverage).toEqual(EXPECTED_RESPONSE_OVERAGE);
    },
    TEST_TIMEOUT_MS
  );

  test(
    "degrades the workflow item only (keeps the catalog up) when the workflow price has no free first tier",
    async () => {
      const paidFromFirstUnit = {
        ...createWorkflowRunsPrice("price_pro_workflow_runs"),
        tiers: [
          {
            flat_amount: null,
            flat_amount_decimal: null,
            unit_amount: 8,
            unit_amount_decimal: "8",
            up_to: 2000,
          },
          {
            flat_amount: null,
            flat_amount_decimal: null,
            unit_amount: 2,
            unit_amount_decimal: "2",
            up_to: null,
          },
        ],
      };

      mocks.pricesList.mockResolvedValue({
        data: [...STANDARD_CATALOG_PRICES, paidFromFirstUnit],
        has_more: false,
      });

      const { getStripeBillingCatalogDisplay, getCatalogItemsForPlan } =
        await import("./stripe-billing-catalog");

      const display = await getStripeBillingCatalogDisplay();
      expect(display.pro.monthly.workflowRunsIncluded).toBeNull();
      expect(display.pro.monthly.workflowRunsOverage).toBeNull();

      await expect(getCatalogItemsForPlan("pro", "monthly")).resolves.toEqual([
        { price: "price_pro_monthly", quantity: 1 },
        { price: "price_pro_responses" },
      ]);

      expect(mocks.loggerError).toHaveBeenCalled();
    },
    TEST_TIMEOUT_MS
  );
});
