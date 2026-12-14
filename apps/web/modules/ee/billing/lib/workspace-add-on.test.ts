import { describe, expect, test } from "vitest";
import {
  MAX_EXTRA_WORKSPACES,
  canBuyExtraWorkspaces,
  getAddWorkspaceBillingHref,
  getMinimumExtraWorkspaces,
  getWorkspaceLimit,
  getWorkspacesCardModel,
  planExtraWorkspaceChange,
} from "./workspace-add-on";

describe("getWorkspaceLimit", () => {
  test("adds the extra workspaces to the plan's included ones", () => {
    expect(getWorkspaceLimit(1, 2)).toBe(3);
    expect(getWorkspaceLimit(1, 0)).toBe(1);
  });

  test("keeps an unlimited plan unlimited", () => {
    expect(getWorkspaceLimit(null, 2)).toBeNull();
  });
});

describe("getMinimumExtraWorkspaces", () => {
  test("is the number of workspaces in use beyond the included ones", () => {
    expect(getMinimumExtraWorkspaces({ includedWorkspaces: 1, workspacesInUse: 4 })).toBe(3);
  });

  test("is never below zero", () => {
    expect(getMinimumExtraWorkspaces({ includedWorkspaces: 1, workspacesInUse: 1 })).toBe(0);
    expect(getMinimumExtraWorkspaces({ includedWorkspaces: 3, workspacesInUse: 1 })).toBe(0);
  });
});

describe("planExtraWorkspaceChange", () => {
  test("a higher number is added now", () => {
    expect(planExtraWorkspaceChange({ currentQuantity: 1, targetQuantity: 2, minimumQuantity: 0 })).toEqual({
      type: "add",
    });
  });

  test("a lower number waits for the renewal", () => {
    expect(planExtraWorkspaceChange({ currentQuantity: 3, targetQuantity: 1, minimumQuantity: 1 })).toEqual({
      type: "lower",
    });
  });

  test("the same number keeps it, dropping a lower number scheduled for the renewal", () => {
    expect(planExtraWorkspaceChange({ currentQuantity: 2, targetQuantity: 2, minimumQuantity: 0 })).toEqual({
      type: "keep",
    });
  });

  test("never goes below the workspaces in use", () => {
    expect(planExtraWorkspaceChange({ currentQuantity: 3, targetQuantity: 1, minimumQuantity: 2 })).toEqual({
      type: "refused",
      reason: "below_workspaces_in_use",
    });
  });

  test("adding is allowed while the organization is already over its limit", () => {
    // Raising to a number still below the workspaces in use only helps: it never removes one.
    expect(planExtraWorkspaceChange({ currentQuantity: 0, targetQuantity: 1, minimumQuantity: 2 })).toEqual({
      type: "add",
    });
  });

  test("refuses more than the cap", () => {
    expect(
      planExtraWorkspaceChange({
        currentQuantity: 0,
        targetQuantity: MAX_EXTRA_WORKSPACES + 1,
        minimumQuantity: 0,
      })
    ).toEqual({ type: "refused", reason: "too_many_extra_workspaces" });
  });
});

describe("canBuyExtraWorkspaces", () => {
  const pro = { plan: "pro", catalog: "Q4_26", subscriptionStatus: "active" } as const;

  test("a paying Pro organization of the current catalog can", () => {
    expect(canBuyExtraWorkspaces({ isFormbricksCloud: true, stripe: pro, isContract: false })).toBe(true);
  });

  test("a paying Pro organization with a plan change pending cannot until it applies", () => {
    expect(
      canBuyExtraWorkspaces({
        isFormbricksCloud: true,
        stripe: {
          ...pro,
          pendingChange: {
            type: "plan_change",
            targetPlan: "free",
            targetInterval: "monthly",
            effectiveAt: "2026-02-01T00:00:00.000Z",
          },
        },
        isContract: false,
      })
    ).toBe(false);
  });

  test("Free cannot", () => {
    expect(
      canBuyExtraWorkspaces({
        isFormbricksCloud: true,
        stripe: { plan: "free", catalog: "Q4_26", subscriptionStatus: "active" },
        isContract: false,
      })
    ).toBe(false);
  });

  test("a legacy plan cannot", () => {
    expect(
      canBuyExtraWorkspaces({
        isFormbricksCloud: true,
        stripe: { plan: "pro", catalog: null, subscriptionStatus: "active" },
        isContract: false,
      })
    ).toBe(false);
  });

  test("a contract cannot", () => {
    expect(canBuyExtraWorkspaces({ isFormbricksCloud: true, stripe: pro, isContract: true })).toBe(false);
  });

  test("a Pro trial cannot until it is paid", () => {
    expect(
      canBuyExtraWorkspaces({
        isFormbricksCloud: true,
        stripe: { ...pro, subscriptionStatus: "trialing" },
        isContract: false,
      })
    ).toBe(false);
  });

  test("self-hosted cannot", () => {
    expect(canBuyExtraWorkspaces({ isFormbricksCloud: false, stripe: pro, isContract: false })).toBe(false);
  });
});

describe("getAddWorkspaceBillingHref", () => {
  test("leads to the Workspaces card on Billing", () => {
    expect(getAddWorkspaceBillingHref("org_1")).toBe("/organizations/org_1/settings/billing#workspaces");
  });
});

describe("getWorkspacesCardModel", () => {
  const base = {
    workspacesInUse: 2,
    workspaceLimit: 3,
    extraWorkspaces: { quantity: 2, scheduledQuantity: null, scheduledAt: null },
    canBuy: true,
    hasPaymentMethod: true,
    isOwnerOrManager: true,
    workspacePrice: { currency: "usd", unitAmount: 4900 },
  };

  test("shows the workspaces in use, on the plan and included, and offers more", () => {
    expect(getWorkspacesCardModel(base)).toEqual({
      inUse: 2,
      onPlan: 3,
      included: 1,
      extra: 2,
      minimumExtra: 1,
      scheduled: null,
      purchase: "available",
    });
  });

  test("shows a lower number scheduled for the renewal", () => {
    expect(
      getWorkspacesCardModel({
        ...base,
        extraWorkspaces: { quantity: 2, scheduledQuantity: 1, scheduledAt: "2026-01-01T00:00:00.000Z" },
      }).scheduled
    ).toEqual({ quantity: 1, at: "2026-01-01T00:00:00.000Z" });
  });

  test("asks for a card first when none is on file", () => {
    expect(getWorkspacesCardModel({ ...base, hasPaymentMethod: false }).purchase).toBe(
      "needs_payment_method"
    );
  });

  test.each([
    ["the organization can't buy them", { canBuy: false }],
    ["the caller is not an owner or manager", { isOwnerOrManager: false }],
    ["Stripe has no price for them", { workspacePrice: null }],
  ])("offers nothing when %s", (_name, overrides) => {
    expect(getWorkspacesCardModel({ ...base, ...overrides }).purchase).toBe("hidden");
  });

  test("an organization that never bought any has none extra", () => {
    expect(
      getWorkspacesCardModel({ ...base, workspaceLimit: 1, workspacesInUse: 1, extraWorkspaces: undefined })
    ).toMatchObject({ onPlan: 1, included: 1, extra: 0, minimumExtra: 0 });
  });

  test("an unlimited plan shows no number on the plan", () => {
    expect(getWorkspacesCardModel({ ...base, workspaceLimit: null, canBuy: false })).toMatchObject({
      onPlan: null,
      included: null,
      purchase: "hidden",
    });
  });
});
