import "server-only";
import { logger } from "@formbricks/logger";
import { OperationNotAllowedError } from "@formbricks/types/errors";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { loggableError } from "@/lib/utils/loggable-error";
import type { TCardRefusalReason } from "./card-refusal";
import {
  getCurrentSchedulePhase,
  getMissingAutomaticTax,
  getNextSchedulePhase,
  getOrCreatePlanChangeSchedule,
  getRequiredActiveSubscription,
  hasCollectedPaymentMethod,
  intentRequestOptions,
  listAllActiveEntitlements,
  mapSubscriptionItemsToScheduleItems,
  parseEntitlementLimit,
  type resolveCurrentSubscription,
  resolvePendingPlanChange,
  resolveSubscriptionInterval,
  rollbackFailedPlanChangeScheduleUpdate,
  toCardRefusalError,
} from "./organization-billing";
import {
  getCatalogItemForPlan,
  getExtraWorkspaceQuantity,
  isExtraWorkspacePrice,
  resolveCloudPlanFromSubscription,
} from "./stripe-billing-catalog";
import { stripeClient } from "./stripe-client";
import {
  canBuyExtraWorkspaces,
  getMinimumExtraWorkspaces,
  planExtraWorkspaceChange,
} from "./workspace-add-on";

/**
 * Extra workspaces on the Cloud Pro subscription (ENG-7576, E6): the Stripe side of the Billing ›
 * Workspaces card. Who may buy is `canBuyExtraWorkspaces`; the numbers are `workspace-add-on.ts`.
 */

export const EXTRA_WORKSPACES_NOT_AVAILABLE_ERROR_CODE = "extra_workspaces_not_available";
export const PLAN_CHANGE_PENDING_ERROR_CODE = "plan_change_pending";

export type TExtraWorkspacesChangeResult = {
  /** `added`: charged pro rata now. `scheduled`: the lower number applies at `effectiveAt`. `kept`: no change. */
  mode: "added" | "scheduled" | "kept";
  effectiveAt: string | null;
};

const releaseSubscriptionSchedule = async (
  subscription: NonNullable<Awaited<ReturnType<typeof resolveCurrentSubscription>>>,
  idempotencyKey: string | undefined
): Promise<void> => {
  if (!stripeClient || !subscription.schedule) return;
  const scheduleId =
    typeof subscription.schedule === "string" ? subscription.schedule : subscription.schedule.id;
  await stripeClient.subscriptionSchedules.release(
    scheduleId,
    { preserve_cancel_date: false },
    ...intentRequestOptions(idempotencyKey, "release-schedule")
  );
};

const CARD_REFUSAL_REASONS: ReadonlySet<string> = new Set<TCardRefusalReason>([
  "card_authentication_required",
  "card_declined",
  "card_insufficient_funds",
  "card_expired",
]);

/** A refused card, as `toCardRefusalError` reports it: the one failure where Stripe changed nothing. */
const isCardRefusal = (error: unknown): boolean =>
  error instanceof OperationNotAllowedError && CARD_REFUSAL_REASONS.has(error.message);

/** Adds extra workspaces now: Stripe charges the rest of the current period pro rata, then every invoice. */
const addExtraWorkspacesNow = async (input: {
  organizationId: string;
  subscription: NonNullable<Awaited<ReturnType<typeof resolveCurrentSubscription>>>;
  customerId: string;
  workspacePriceId: string;
  quantity: number;
  /** The lower number scheduled for the renewal, if any: put back when the addition fails. */
  scheduledQuantity: number | null;
  idempotencyKey?: string;
}): Promise<void> => {
  const { organizationId, subscription, customerId, scheduledQuantity, idempotencyKey } = input;
  if (!stripeClient) return;

  // Checked before the release: a customer without a usable tax location fails here, with the
  // scheduled reduction still in place.
  const automaticTax = await getMissingAutomaticTax(subscription, customerId);

  // A lower number scheduled for the renewal is dropped: the schedule would undo this addition.
  await releaseSubscriptionSchedule(subscription, idempotencyKey);

  let quantityWriteStarted = false;
  try {
    if (automaticTax) {
      await stripeClient.subscriptions.update(
        subscription.id,
        { automatic_tax: automaticTax },
        ...intentRequestOptions(idempotencyKey, "prepare-subscription")
      );
    }
    quantityWriteStarted = true;
    await updateExtraWorkspaceQuantity(input);
  } catch (error) {
    // The addition did not happen when the quantity write never started, or when the card was refused:
    // the subscription still has its old number, so put back the lower number the release dropped. Any
    // other quantity-write error (a timeout, a lost connection) leaves the outcome unknown, and
    // rewriting the phase from this pre-addition snapshot could take away a workspace Stripe already
    // charged for, so the reduction stays dropped and is logged.
    const hadScheduledReduction = Boolean(subscription.schedule) && scheduledQuantity !== null;
    const additionDidNotHappen = !quantityWriteStarted || isCardRefusal(error);
    if (hadScheduledReduction && !additionDidNotHappen) {
      logger.warn(
        { ...loggableError(error), organizationId, subscriptionId: subscription.id },
        "Extra-workspace addition failed with an unknown outcome; the scheduled reduction was not put back"
      );
    }
    if (hadScheduledReduction && scheduledQuantity !== null && additionDidNotHappen) {
      await lowerExtraWorkspacesAtRenewal({
        organizationId,
        subscription: { ...subscription, schedule: null },
        quantity: scheduledQuantity,
        idempotencyKey: idempotencyKey ? `${idempotencyKey}:restore` : undefined,
      }).catch((restoreError: unknown) => {
        logger.error(
          { ...loggableError(restoreError), organizationId, subscriptionId: subscription.id },
          "Could not put back the scheduled extra-workspace reduction after a failed addition"
        );
      });
    }
    throw error;
  }
};

const updateExtraWorkspaceQuantity = async (input: {
  subscription: NonNullable<Awaited<ReturnType<typeof resolveCurrentSubscription>>>;
  workspacePriceId: string;
  quantity: number;
  idempotencyKey?: string;
}): Promise<void> => {
  const { subscription, workspacePriceId, quantity, idempotencyKey } = input;
  if (!stripeClient) return;

  const workspaceItem = subscription.items.data.find((item) => isExtraWorkspacePrice(item.price));
  // error_if_incomplete charges the proration synchronously and rolls back on a refused card, so a
  // workspace is never granted on an unpaid invoice.
  await stripeClient.subscriptions
    .update(
      subscription.id,
      {
        items: [workspaceItem ? { id: workspaceItem.id, quantity } : { price: workspacePriceId, quantity }],
        proration_behavior: "always_invoice",
        payment_behavior: "error_if_incomplete",
      },
      ...intentRequestOptions(idempotencyKey, "extra-workspaces")
    )
    .catch((error: unknown) => {
      throw toCardRefusalError(error);
    });
};

/** Lowers the extra workspaces at the next renewal, with a schedule whose next phase carries the new number. */
const lowerExtraWorkspacesAtRenewal = async (input: {
  organizationId: string;
  subscription: NonNullable<Awaited<ReturnType<typeof resolveCurrentSubscription>>>;
  quantity: number;
  idempotencyKey?: string;
}): Promise<string> => {
  const { organizationId, subscription, quantity, idempotencyKey } = input;
  if (!stripeClient) {
    throw new Error("Stripe is not configured");
  }

  const currentItems = mapSubscriptionItemsToScheduleItems(subscription.items.data);
  const workspaceItem = subscription.items.data.find((item) => isExtraWorkspacePrice(item.price));
  const nextItems = mapSubscriptionItemsToScheduleItems([
    ...subscription.items.data.filter((item) => !isExtraWorkspacePrice(item.price)),
    ...(workspaceItem && quantity > 0 ? [{ price: workspaceItem.price, quantity }] : []),
  ]);
  // Phases are rewritten whole, so a phase without it would switch automatic tax off at its start.
  const taxParams = subscription.automatic_tax?.enabled ? { automatic_tax: { enabled: true } } : {};

  const { schedule, createdSchedule } = await getOrCreatePlanChangeSchedule(subscription, idempotencyKey);
  const currentPhase = getCurrentSchedulePhase(schedule);

  try {
    await stripeClient.subscriptionSchedules.update(
      schedule.id,
      {
        end_behavior: "release",
        metadata: { organizationId },
        proration_behavior: "none",
        phases: [
          {
            start_date: currentPhase.start_date,
            end_date: currentPhase.end_date,
            items: currentItems,
            ...taxParams,
          },
          { start_date: currentPhase.end_date, items: nextItems, ...taxParams },
        ],
      },
      ...intentRequestOptions(idempotencyKey, "update-schedule")
    );
  } catch (error) {
    await rollbackFailedPlanChangeScheduleUpdate({
      organizationId,
      subscriptionId: subscription.id,
      scheduleId: schedule.id,
      createdSchedule,
      hadCancelAtPeriodEnd: false,
    });
    throw error;
  }

  return new Date(currentPhase.end_date * 1000).toISOString();
};

/**
 * Sets the number of extra workspaces on a paying Pro subscription of the current catalog (ENG-7576, E6).
 * A higher number is added now and charged pro rata; a lower one applies at the next renewal and never
 * goes below the workspaces in use; the same number keeps it, dropping a lower one scheduled for the
 * renewal. Refuses (`OperationNotAllowedError`) whoever `canBuyExtraWorkspaces` refuses (Free, legacy
 * plans, a trial, a contract, whose `contract` feature the caller reads), a pending plan change and a
 * subscription without a card.
 */
export const changeExtraWorkspaces = async (input: {
  organizationId: string;
  customerId: string;
  quantity: number;
  workspacesInUse: number;
  isContract: boolean;
  idempotencyKey?: string;
}): Promise<TExtraWorkspacesChangeResult> => {
  const { organizationId, customerId, quantity, workspacesInUse, isContract, idempotencyKey } = input;
  const subscription = await getRequiredActiveSubscription(organizationId, customerId);
  const { plan, catalog } = resolveCloudPlanFromSubscription(subscription);
  const interval = resolveSubscriptionInterval(subscription);

  // The same rule the Workspaces card and the workspace-limit modal read, on the live subscription.
  const canBuy = canBuyExtraWorkspaces({
    isFormbricksCloud: IS_FORMBRICKS_CLOUD,
    stripe: { plan, catalog, subscriptionStatus: subscription.status },
    isContract,
  });
  if (!canBuy || !interval) {
    throw new OperationNotAllowedError(EXTRA_WORKSPACES_NOT_AVAILABLE_ERROR_CODE);
  }

  const { workspacePrice } = await getCatalogItemForPlan("pro", interval);
  if (!workspacePrice) {
    throw new OperationNotAllowedError(EXTRA_WORKSPACES_NOT_AVAILABLE_ERROR_CODE);
  }

  const nextPhase = await getNextSchedulePhase(subscription);
  if (resolvePendingPlanChange(subscription, nextPhase)) {
    throw new OperationNotAllowedError(PLAN_CHANGE_PENDING_ERROR_CODE);
  }

  if (!(await hasCollectedPaymentMethod(subscription, customerId))) {
    throw new OperationNotAllowedError("payment_method_required");
  }

  const includedWorkspaces = parseEntitlementLimit(
    await listAllActiveEntitlements(customerId),
    "workspace-limit-"
  );
  if (includedWorkspaces == null) {
    // Unlimited, or a plan whose limit Stripe does not name: nothing to add to.
    throw new OperationNotAllowedError(EXTRA_WORKSPACES_NOT_AVAILABLE_ERROR_CODE);
  }

  const change = planExtraWorkspaceChange({
    currentQuantity: getExtraWorkspaceQuantity(subscription.items.data),
    targetQuantity: quantity,
    minimumQuantity: getMinimumExtraWorkspaces({ includedWorkspaces, workspacesInUse }),
  });

  const { type } = change;
  switch (type) {
    case "refused":
      throw new OperationNotAllowedError(change.reason);
    case "add":
      await addExtraWorkspacesNow({
        organizationId,
        subscription,
        scheduledQuantity: nextPhase ? getExtraWorkspaceQuantity(nextPhase.items) : null,
        customerId,
        workspacePriceId: workspacePrice.id,
        quantity,
        idempotencyKey,
      });
      return { mode: "added", effectiveAt: null };
    case "lower":
      return {
        mode: "scheduled",
        effectiveAt: await lowerExtraWorkspacesAtRenewal({
          organizationId,
          subscription,
          quantity,
          idempotencyKey,
        }),
      };
    case "keep":
      await releaseSubscriptionSchedule(subscription, idempotencyKey);
      return { mode: "kept", effectiveAt: null };
  }
  throw new Error("Unhandled extra workspace change", { cause: type satisfies never });
};
