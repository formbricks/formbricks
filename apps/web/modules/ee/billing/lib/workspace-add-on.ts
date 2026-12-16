import type {
  TOrganizationStripeBilling,
  TOrganizationStripeExtraWorkspaces,
} from "@formbricks/types/organizations";
import { getOrganizationBillingPath } from "@/modules/settings/lib/routes";
import { getCurrentCatalogPlan } from "./cloud-plan";

/**
 * Extra workspaces on Cloud Pro (ENG-7576, engineering decision E6): a per-unit price of kind `workspaces`
 * on the Pro subscription. The workspace limit is the plan's included number plus the quantity. Adding one
 * is charged pro rata now; a lower number takes effect at the next renewal and never goes below the
 * workspaces in use. Client-safe.
 */

/** The most extra workspaces one organization can hold; more is a conversation with sales. */
export const MAX_EXTRA_WORKSPACES = 100;

/**
 * The workspace limit: the plan's included workspaces plus the extra ones. `null` (unlimited) stays
 * unlimited.
 */
export const getWorkspaceLimit = (
  includedWorkspaces: number | null,
  extraWorkspaces: number
): number | null => (includedWorkspaces === null ? null : includedWorkspaces + extraWorkspaces);

/** The fewest extra workspaces the organization can go down to: the workspaces in use beyond the included. */
export const getMinimumExtraWorkspaces = ({
  includedWorkspaces,
  workspacesInUse,
}: {
  includedWorkspaces: number;
  workspacesInUse: number;
}): number => Math.max(0, workspacesInUse - includedWorkspaces);

export type TExtraWorkspaceRefusal = "below_workspaces_in_use" | "too_many_extra_workspaces";

export type TExtraWorkspaceChange =
  | { type: "add" }
  | { type: "lower" }
  | { type: "keep" }
  | { type: "refused"; reason: TExtraWorkspaceRefusal };

/**
 * How a new number of extra workspaces applies: a higher one is added now, a lower one waits for the
 * renewal, and the same one keeps it (and drops a lower number scheduled for the renewal).
 */
export const planExtraWorkspaceChange = ({
  currentQuantity,
  targetQuantity,
  minimumQuantity,
}: {
  currentQuantity: number;
  targetQuantity: number;
  minimumQuantity: number;
}): TExtraWorkspaceChange => {
  if (targetQuantity > MAX_EXTRA_WORKSPACES) return { type: "refused", reason: "too_many_extra_workspaces" };
  if (targetQuantity > currentQuantity) return { type: "add" };
  if (targetQuantity === currentQuantity) return { type: "keep" };
  if (targetQuantity < minimumQuantity) return { type: "refused", reason: "below_workspaces_in_use" };
  return { type: "lower" };
};

/**
 * Whether the organization can buy extra workspaces: a paying Pro of the current catalog on Cloud. Not
 * Free, not a legacy plan, not a contract (the contract sets the number), not a trial until it is paid,
 * and not while a plan change is pending (the snapshot's `pendingChange`, so the Workspaces card and the
 * workspace-limit modal agree; the endpoint reads the live schedule itself and answers
 * `plan_change_pending`).
 */
export const canBuyExtraWorkspaces = ({
  isFormbricksCloud,
  stripe,
  isContract,
}: {
  isFormbricksCloud: boolean;
  stripe:
    | Pick<TOrganizationStripeBilling, "plan" | "catalog" | "subscriptionStatus" | "pendingChange">
    | null
    | undefined;
  isContract: boolean;
}): boolean =>
  isFormbricksCloud &&
  !isContract &&
  !stripe?.pendingChange &&
  getCurrentCatalogPlan(stripe) === "pro" &&
  stripe?.subscriptionStatus !== "trialing";

/** The id of the Billing › Workspaces card, the anchor links to it end with. */
export const WORKSPACES_CARD_ANCHOR = "workspaces";

/** Billing › Workspaces, where a Pro owner who reached the workspace limit adds one. */
export const getAddWorkspaceBillingHref = (organizationId: string): string =>
  `${getOrganizationBillingPath(organizationId, true)}#${WORKSPACES_CARD_ANCHOR}`;

export type TWorkspacesCardModel = {
  inUse: number;
  /** The workspace limit; null when unlimited. */
  onPlan: number | null;
  /** The plan's own workspaces, without the extra ones; null when unlimited. */
  included: number | null;
  extra: number;
  /** The fewest extra workspaces the organization can lower to. */
  minimumExtra: number;
  scheduled: { quantity: number; at: string } | null;
  /** `available`: the card offers extra workspaces. `needs_payment_method`: a card has to be added first. */
  purchase: "available" | "needs_payment_method" | "hidden";
};

/** What the Billing › Workspaces card shows. */
export const getWorkspacesCardModel = ({
  workspacesInUse,
  workspaceLimit,
  extraWorkspaces,
  canBuy,
  hasPaymentMethod,
  isOwnerOrManager,
  workspacePrice,
}: {
  workspacesInUse: number;
  workspaceLimit: number | null;
  extraWorkspaces: TOrganizationStripeExtraWorkspaces | undefined;
  canBuy: boolean;
  hasPaymentMethod: boolean;
  isOwnerOrManager: boolean;
  workspacePrice: { currency: string; unitAmount: number | null } | null;
}): TWorkspacesCardModel => {
  const extra = extraWorkspaces?.quantity ?? 0;
  const included = workspaceLimit === null ? null : Math.max(0, workspaceLimit - extra);
  const scheduled =
    extraWorkspaces?.scheduledQuantity != null && extraWorkspaces.scheduledAt
      ? { quantity: extraWorkspaces.scheduledQuantity, at: extraWorkspaces.scheduledAt }
      : null;

  const getPurchase = (): TWorkspacesCardModel["purchase"] => {
    if (!canBuy || !isOwnerOrManager || workspacePrice?.unitAmount == null || included === null)
      return "hidden";
    return hasPaymentMethod ? "available" : "needs_payment_method";
  };

  return {
    inUse: workspacesInUse,
    onPlan: workspaceLimit,
    included,
    extra,
    minimumExtra:
      included === null ? 0 : getMinimumExtraWorkspaces({ includedWorkspaces: included, workspacesInUse }),
    scheduled,
    purchase: getPurchase(),
  };
};
