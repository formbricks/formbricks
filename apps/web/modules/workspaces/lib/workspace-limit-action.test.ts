import { describe, expect, test } from "vitest";
import type { TOrganizationStripeBilling } from "@formbricks/types/organizations";
import { PRO_LICENSE_PORTAL_URL } from "@/modules/entitlements/lib/go-links";
import {
  getWorkspaceLimitAction,
  getWorkspaceLimitDescription,
  getWorkspaceLimitOffer,
} from "./workspace-limit-action";

const PAID_PRO: Pick<TOrganizationStripeBilling, "plan" | "catalog" | "subscriptionStatus"> = {
  plan: "pro",
  catalog: "Q4_26",
  subscriptionStatus: "active",
};
const FREE: Pick<TOrganizationStripeBilling, "plan" | "catalog" | "subscriptionStatus"> = {
  plan: "free",
  catalog: "Q4_26",
  subscriptionStatus: "active",
};
const NO_KEY = { active: false };

const cloud = { organizationId: "org-1", isFormbricksCloud: true, isContract: false, license: NO_KEY };
const selfHosted = { organizationId: "org-1", isFormbricksCloud: false, isContract: false, stripe: null };

describe("getWorkspaceLimitOffer", () => {
  test("Cloud Pro adds a workspace on Billing", () => {
    expect(getWorkspaceLimitOffer({ ...cloud, stripe: PAID_PRO })).toEqual({
      type: "add-workspace",
      href: "/organizations/org-1/settings/billing#workspaces",
      isExternal: false,
    });
  });

  test("Cloud Pro with a plan change pending gets no offer, as Billing locks the Workspaces card then", () => {
    expect(
      getWorkspaceLimitOffer({
        ...cloud,
        stripe: {
          ...PAID_PRO,
          pendingChange: {
            type: "plan_change",
            targetPlan: "free",
            targetInterval: "monthly",
            effectiveAt: "2026-02-01T00:00:00.000Z",
          },
        },
      })
    ).toEqual({ type: "none" });
  });

  test("Cloud Free upsells Pro", () => {
    expect(getWorkspaceLimitOffer({ ...cloud, stripe: FREE })).toEqual({ type: "upsell" });
  });

  test("a self-hosted Pro key adds a workspace in the license's customer portal", () => {
    expect(getWorkspaceLimitOffer({ ...selfHosted, license: { active: true, plan: "pro" } })).toEqual({
      type: "add-workspace",
      href: PRO_LICENSE_PORTAL_URL,
      isExternal: true,
    });
  });

  test("a self-hosted Lite key or no key upsells the Pro license", () => {
    expect(getWorkspaceLimitOffer({ ...selfHosted, license: { active: true, plan: "lite" } })).toEqual({
      type: "upsell",
    });
    expect(getWorkspaceLimitOffer({ ...selfHosted, license: NO_KEY })).toEqual({ type: "upsell" });
  });

  test("a contract gets no offer: its contract sets the number of workspaces", () => {
    expect(getWorkspaceLimitOffer({ ...cloud, stripe: PAID_PRO, isContract: true })).toEqual({
      type: "none",
    });
    expect(
      getWorkspaceLimitOffer({ ...selfHosted, isContract: true, license: { active: true, plan: "pro" } })
    ).toEqual({ type: "none" });
  });
});

describe("getWorkspaceLimitAction", () => {
  const base = { organizationId: "org-1", isFormbricksCloud: true, isOwnerOrManager: true };

  test("an offer to add a workspace leads there", () => {
    expect(
      getWorkspaceLimitAction({
        ...base,
        offer: { type: "add-workspace", href: PRO_LICENSE_PORTAL_URL, isExternal: true },
      })
    ).toEqual({ type: "add-workspace", href: PRO_LICENSE_PORTAL_URL, isExternal: true });
  });

  test("without a workspace to add, Cloud upsells Pro on Billing", () => {
    expect(getWorkspaceLimitAction({ ...base, offer: { type: "upsell" } })).toEqual({
      type: "upgrade-to-pro",
      href: "/organizations/org-1/settings/billing",
    });
  });

  test("a member who is not an owner or manager is asked to reach one, even where a workspace can be added", () => {
    expect(
      getWorkspaceLimitAction({
        ...base,
        isOwnerOrManager: false,
        offer: {
          type: "add-workspace",
          href: "/organizations/org-1/settings/billing#workspaces",
          isExternal: false,
        },
      })
    ).toEqual({ type: "ask-owner-or-manager" });
  });

  test("a contract has no next step, for anyone", () => {
    expect(getWorkspaceLimitAction({ ...base, offer: { type: "none" } })).toEqual({ type: "none" });
    expect(getWorkspaceLimitAction({ ...base, isOwnerOrManager: false, offer: { type: "none" } })).toEqual({
      type: "none",
    });
  });
});

describe("getWorkspaceLimitDescription", () => {
  const addOnBilling = { type: "add-workspace", href: "/billing", isExternal: false } as const;

  test("an owner who can add a workspace is told where", () => {
    expect(getWorkspaceLimitDescription(addOnBilling)).toBe("add-on-billing");
    expect(getWorkspaceLimitDescription({ ...addOnBilling, isExternal: true })).toBe("add-in-license-portal");
  });

  // A member is asked to reach an owner or manager, so telling them to add a workspace would contradict it.
  test("a member who cannot add one gets the limit", () => {
    const action = getWorkspaceLimitAction({
      organizationId: "org-1",
      isFormbricksCloud: true,
      isOwnerOrManager: false,
      offer: addOnBilling,
    });

    expect(getWorkspaceLimitDescription(action)).toBe("limit");
  });
});
