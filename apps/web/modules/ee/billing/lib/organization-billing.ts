import "server-only";
import Stripe from "stripe";
import { createCacheKey } from "@formbricks/cache";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import {
  type TCloudBillingInterval,
  type TCloudBillingPlan,
  type TOrganizationBilling,
  type TOrganizationStripeBilling,
  type TOrganizationStripeExtraWorkspaces,
  type TOrganizationStripePendingChange,
  type TOrganizationStripeSubscriptionStatus,
} from "@formbricks/types/organizations";
import { cache } from "@/lib/cache";
import { IS_FORMBRICKS_CLOUD, WEBAPP_URL } from "@/lib/constants";
import { capturePostHogEvent, groupIdentifyPostHog } from "@/lib/posthog";
import { loggableError } from "@/lib/utils/loggable-error";
import { isUniqueConstraintError } from "@/lib/utils/prisma-constraint";
import { BILLING_SYNC_LOCK_TTL_MS, acquireOrganizationBillingLock } from "./billing-lock";
import { getCardRefusalReason } from "./card-refusal";
import { CLOUD_FREE_PLAN_LIMITS } from "./cloud-plan";
import { buildFreeTrialEndParams, getFreeTrialEndUnix, hasFreeTrialFallback } from "./free-trial-end";
import {
  type TSellableCloudPlan,
  getCatalogItemForPlan,
  getCatalogItemsForPlan,
  getExtraWorkspaceQuantity,
  getIntervalFromPrice,
  getPriceKindFromPrice,
  isExtraWorkspacePrice,
} from "./stripe-billing-catalog";
import { stripeClient } from "./stripe-client";
import {
  CLOUD_PLAN_LEVEL,
  CURRENT_CLOUD_CATALOG,
  type TCloudPlanIdentity,
  type TCloudStripePlan,
  getCloudPlanIdentityFromPrice,
  getCloudPlanIdentityFromProduct,
} from "./stripe-plan";
import {
  BILLING_CURRENCY_CONFLICT_ERROR_CODE,
  isCanceledSubscriptionUpdateError,
  isFreeSubscription,
  isSubscriptionCurrencyMismatch,
  toBillingCurrencyConflictError,
} from "./subscription-currency";
import {
  canBuyExtraWorkspaces,
  getMinimumExtraWorkspaces,
  getWorkspaceLimit,
  planExtraWorkspaceChange,
} from "./workspace-add-on";

const BILLING_SYNC_STALE_MS = 5 * 60 * 1000;
/**
 * Stripe request options for one write of a caller's intent (one click on a plan, say): the intent's
 * idempotency key with the step appended, so every write the intent makes has its own key and a retry of
 * the same intent replays each of them instead of repeating it. No options at all without a key, so such
 * a call stays the request it always was.
 */
const intentRequestOptions = (
  idempotencyKey: string | undefined,
  step: string
): [Stripe.RequestOptions] | [] => (idempotencyKey ? [{ idempotencyKey: `${idempotencyKey}:${step}` }] : []);

const ACTIVE_SUBSCRIPTION_STATUSES = new Set<string>(["trialing", "active", "past_due", "unpaid", "paused"]);

const ORGANIZATION_BILLING_SELECT = {
  stripeCustomerId: true,
  limits: true,
  usageCycleAnchor: true,
  stripe: true,
} satisfies Prisma.OrganizationBillingSelect;

type TOrganizationBillingRecord = Prisma.OrganizationBillingGetPayload<{
  select: typeof ORGANIZATION_BILLING_SELECT;
}>;

const getBillingCacheKey = (organizationId: string) => createCacheKey.organization.billing(organizationId);

export const invalidateOrganizationBillingCache = async (organizationId: string): Promise<void> => {
  await cache.del([getBillingCacheKey(organizationId)]);
};

export const getDefaultOrganizationBilling = (): TOrganizationBilling => ({
  limits: {
    workspaces: IS_FORMBRICKS_CLOUD ? CLOUD_FREE_PLAN_LIMITS.workspaces : 3,
    monthly: {
      responses: IS_FORMBRICKS_CLOUD ? CLOUD_FREE_PLAN_LIMITS.monthlyResponses : 1500,
      // No included workflow runs by default — a plan entitlement grants the volume, and
      // self-hosted gates workflows by the boolean license feature rather than metering.
      workflowRuns: null,
    },
  },
  stripeCustomerId: null,
  usageCycleAnchor: null,
});

const mapBillingRecord = (billing: TOrganizationBillingRecord | null): TOrganizationBilling | null => {
  if (!billing) {
    return null;
  }

  return {
    stripeCustomerId: billing.stripeCustomerId,
    limits: billing.limits,
    usageCycleAnchor: billing.usageCycleAnchor,
    ...(billing.stripe == null ? {} : { stripe: billing.stripe }),
  };
};

const toIsoStringOrNull = (date: Date | null | undefined): string | null =>
  date ? date.toISOString() : null;

const isPaidCloudPlan = (plan: TCloudBillingPlan | null | undefined): boolean =>
  plan === "pro" || plan === "scale";

const getDateFromBilling = (value: string | null | undefined): Date | null => {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const updatePendingPlanChangeSnapshot = async (
  organizationId: string,
  pendingChange: TOrganizationStripePendingChange | null
): Promise<void> => {
  const existingBilling = await ensureOrganizationBillingRecord(organizationId);
  if (!existingBilling) {
    throw new ResourceNotFoundError("OrganizationBilling", organizationId);
  }

  const nextStripeSnapshot = existingBilling.stripe ? { ...existingBilling.stripe } : {};

  await prisma.organizationBilling.update({
    where: { organizationId },
    data: {
      stripe: {
        ...nextStripeSnapshot,
        pendingChange,
        lastSyncedAt: new Date().toISOString(),
      },
    },
  });

  await invalidateOrganizationBillingCache(organizationId);
};

const listAllActiveEntitlements = async (customerId: string): Promise<string[]> => {
  if (!stripeClient) return [];

  const featureLookupKeys: string[] = [];
  let startingAfter: string | undefined;

  do {
    const result = await stripeClient.entitlements.activeEntitlements.list({
      customer: customerId,
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });

    for (const entitlement of result.data) {
      if (entitlement.lookup_key) {
        featureLookupKeys.push(entitlement.lookup_key);
      }
    }

    const lastItem = result.data.at(-1);
    startingAfter = result.has_more && lastItem ? lastItem.id : undefined;
  } while (startingAfter);

  return [...new Set(featureLookupKeys)];
};

const parseEntitlementLimit = (features: string[], prefix: string): number | null | undefined => {
  let maxValue: number | null | undefined;

  for (const feature of features) {
    if (!feature.startsWith(prefix)) continue;
    const rawValue = feature.slice(prefix.length);
    if (rawValue === "unlimited") {
      return null;
    }
    if (!/^\d+$/.test(rawValue)) continue;
    const parsed = Number.parseInt(rawValue, 10);
    if (Number.isNaN(parsed)) continue;
    if (maxValue == null) {
      maxValue = parsed;
      continue;
    }
    maxValue = Math.max(maxValue, parsed);
  }

  return maxValue;
};

const hydrateSubscriptionProducts = async <
  TSubscription extends {
    items: {
      data: Array<{
        price: {
          product: string | Stripe.Product | Stripe.DeletedProduct;
        };
      }>;
    };
  },
>(
  subscriptions: TSubscription[]
): Promise<TSubscription[]> => {
  if (!stripeClient || subscriptions.length === 0) {
    return subscriptions;
  }
  const client = stripeClient;

  const productIds = [
    ...new Set(
      subscriptions.flatMap((subscription) =>
        subscription.items.data.flatMap((item) =>
          typeof item.price.product === "string" ? [item.price.product] : []
        )
      )
    ),
  ];

  if (productIds.length === 0) {
    return subscriptions;
  }

  const products = await Promise.all(
    productIds.map(async (productId) => [productId, await client.products.retrieve(productId)] as const)
  );

  const productsById = new Map(products);

  return subscriptions.map((subscription) => ({
    ...subscription,
    items: {
      ...subscription.items,
      data: subscription.items.data.map((item) => ({
        ...item,
        price: {
          ...item.price,
          product:
            typeof item.price.product === "string"
              ? (productsById.get(item.price.product) ?? item.price.product)
              : item.price.product,
        },
      })),
    },
  }));
};

const hydratePrices = async <
  TPriceContainer extends {
    price: string | Stripe.Price | Stripe.DeletedPrice;
  },
>(
  items: TPriceContainer[]
): Promise<Array<TPriceContainer & { price: Stripe.Price }>> => {
  if (!stripeClient || items.length === 0) {
    return items.filter(
      (item): item is TPriceContainer & { price: Stripe.Price } =>
        typeof item.price !== "string" && !item.price.deleted
    );
  }
  const client = stripeClient;

  const missingPriceIds = [
    ...new Set(items.flatMap((item) => (typeof item.price === "string" ? [item.price] : []))),
  ];

  const retrievedPrices = await Promise.all(
    missingPriceIds.map(
      async (priceId) =>
        [
          priceId,
          await client.prices.retrieve(priceId, {
            expand: ["product"],
          }),
        ] as const
    )
  );

  const pricesById = new Map(retrievedPrices);

  return items.flatMap((item) => {
    if (typeof item.price !== "string") {
      if (item.price.deleted) {
        return [];
      }

      return [{ ...item, price: item.price }];
    }

    const price = pricesById.get(item.price);
    if (!price) {
      return [];
    }

    return [{ ...item, price }];
  });
};

const getBasePriceFromSubscription = (
  subscription: {
    items: {
      data: Array<{
        id?: string;
        price: Stripe.Price;
      }>;
    };
  } | null
): Stripe.Price | null => {
  if (!subscription) {
    return null;
  }

  return (
    // Legacy plans included: their base price still tells the interval.
    subscription.items.data.find((item) => {
      const { plan } = getCloudPlanIdentityFromPrice(item.price);
      const kind = getPriceKindFromPrice(item.price);

      return plan !== "unknown" && kind === "base";
    })?.price ?? null
  );
};

const resolveSubscriptionInterval = (
  subscription: Awaited<ReturnType<typeof resolveCurrentSubscription>>
): TCloudBillingInterval | null => {
  return getIntervalFromPrice(getBasePriceFromSubscription(subscription));
};

const mapSubscriptionItemsToScheduleItems = (
  items: Array<{
    price: Stripe.Price;
    quantity?: number | null;
  }>
): Array<Stripe.SubscriptionScheduleUpdateParams.Phase.Item> => {
  return items.map((item) => {
    const scheduleItem: Stripe.SubscriptionScheduleUpdateParams.Phase.Item = {
      price: item.price.id,
    };

    if (item.price.recurring?.usage_type !== "metered") {
      scheduleItem.quantity = item.quantity ?? 1;
    }

    return scheduleItem;
  });
};

/**
 * The phase a subscription's schedule moves to at the end of the current one, with its prices, or null when
 * there is no schedule or no next phase.
 */
const getNextSchedulePhase = async (
  subscription: Awaited<ReturnType<typeof resolveCurrentSubscription>>
): Promise<{
  startDate: number;
  items: Array<{ price: Stripe.Price; quantity?: number | null }>;
} | null> => {
  if (!stripeClient || !subscription?.schedule) {
    return null;
  }

  const scheduleId =
    typeof subscription.schedule === "string" ? subscription.schedule : subscription.schedule.id;
  const schedule = await stripeClient.subscriptionSchedules.retrieve(scheduleId);
  const currentPhaseEnd = schedule.current_phase?.end_date ?? null;

  if (!currentPhaseEnd) {
    return null;
  }

  const nextPhase = schedule.phases.find((phase) => phase.start_date >= currentPhaseEnd);
  if (!nextPhase) {
    return null;
  }

  const items = await hydratePrices(
    nextPhase.items.map((item) => ({
      price: item.price,
      quantity: item.quantity,
    }))
  );

  return { startDate: nextPhase.start_date, items };
};

type TNextSchedulePhase = Awaited<ReturnType<typeof getNextSchedulePhase>>;

const getPendingPlanChangeFromSchedule = (
  subscription: Awaited<ReturnType<typeof resolveCurrentSubscription>>,
  nextPhase: TNextSchedulePhase
): TOrganizationStripePendingChange | null => {
  if (!nextPhase) {
    return null;
  }

  const basePrice =
    nextPhase.items.find((item) => getPriceKindFromPrice(item.price) === "base")?.price ?? null;

  // A next phase on the same base price changes only the number of extra workspaces (ENG-7576): that is
  // no plan change.
  if (basePrice && basePrice.id === getBasePriceFromSubscription(subscription)?.id) {
    return null;
  }
  // A schedule made before the Q4_26 catalog can still move between legacy plans (Scale to the old Pro).
  const { plan: targetPlan } = getCloudPlanIdentityFromPrice(basePrice);

  if (targetPlan === "custom" || targetPlan === "unknown") {
    return null;
  }

  return {
    type: "plan_change",
    targetPlan,
    targetInterval: getIntervalFromPrice(basePrice),
    effectiveAt: new Date(nextPhase.startDate * 1000).toISOString(),
  };
};

/**
 * The extra workspaces on the subscription, and a different number the schedule moves to at the renewal
 * (a lowered quantity waits for it). A move to another plan is a plan change, not a scheduled quantity.
 */
const resolveExtraWorkspaces = (
  subscription: Awaited<ReturnType<typeof resolveCurrentSubscription>>,
  nextPhase: TNextSchedulePhase,
  pendingChange: TOrganizationStripePendingChange | null
): TOrganizationStripeExtraWorkspaces => {
  const quantity = subscription ? getExtraWorkspaceQuantity(subscription.items.data) : 0;
  const scheduledQuantity = nextPhase && !pendingChange ? getExtraWorkspaceQuantity(nextPhase.items) : null;

  if (nextPhase && scheduledQuantity !== null && scheduledQuantity !== quantity) {
    return {
      quantity,
      scheduledQuantity,
      scheduledAt: new Date(nextPhase.startDate * 1000).toISOString(),
    };
  }

  return { quantity, scheduledQuantity: null, scheduledAt: null };
};

const getSubscriptionTopPlanLevel = (
  subscription: {
    items: {
      data: Array<{
        price: {
          product: string | Stripe.Product | Stripe.DeletedProduct;
        };
      }>;
    };
  } | null
): number => {
  if (!subscription) return CLOUD_PLAN_LEVEL.unknown;

  let topLevel: number = CLOUD_PLAN_LEVEL.unknown;

  for (const item of subscription.items.data) {
    const { plan } = getCloudPlanIdentityFromProduct(item.price.product);
    topLevel = Math.max(topLevel, CLOUD_PLAN_LEVEL[plan]);
  }

  return topLevel;
};

const resolveCurrentSubscription = async (customerId: string) => {
  if (!stripeClient) return null;

  const subscriptions = await stripeClient.subscriptions.list({
    customer: customerId,
    status: "all",
    limit: 20,
    expand: ["data.schedule"],
  });
  const subscriptionsWithProducts = await hydrateSubscriptionProducts(subscriptions.data);

  const preferred = [...subscriptionsWithProducts]
    .filter((subscription) => ACTIVE_SUBSCRIPTION_STATUSES.has(subscription.status))
    .sort((left, right) => {
      const leftLevel = getSubscriptionTopPlanLevel(left);
      const rightLevel = getSubscriptionTopPlanLevel(right);

      if (leftLevel !== rightLevel) {
        return rightLevel - leftLevel;
      }

      return right.created - left.created;
    })[0];

  return preferred ?? null;
};

/**
 * The plan of the subscription and its catalog: the item of the highest plan level decides (the add-on and
 * metered items of a plan carry the plan's own tags). Without a subscription the organization is on Free.
 */
const resolveCloudPlanFromSubscription = (
  subscription: Awaited<ReturnType<typeof resolveCurrentSubscription>>
): TCloudPlanIdentity => {
  if (!subscription) return { plan: "free", catalog: CURRENT_CLOUD_CATALOG };

  let resolved: TCloudPlanIdentity = { plan: "unknown", catalog: null };

  for (const item of subscription.items.data) {
    const identity = getCloudPlanIdentityFromProduct(item.price.product);
    if (CLOUD_PLAN_LEVEL[identity.plan] > CLOUD_PLAN_LEVEL[resolved.plan]) {
      resolved = identity;
    }
  }

  return resolved;
};

const isLegacyCloudPlanIdentity = ({ plan, catalog }: TCloudPlanIdentity): boolean =>
  catalog !== CURRENT_CLOUD_CATALOG && (plan === "hobby" || plan === "pro" || plan === "scale");

const resolveSubscriptionStatus = (
  subscription: Awaited<ReturnType<typeof resolveCurrentSubscription>>
): TOrganizationStripeSubscriptionStatus | null => {
  return subscription?.status ?? null;
};

const resolveUsageCycleAnchor = (
  subscription: Awaited<ReturnType<typeof resolveCurrentSubscription>>
): Date | null => {
  if (!subscription?.billing_cycle_anchor) return null;

  return new Date(subscription.billing_cycle_anchor * 1000);
};

const resolvePendingChangeEffectiveAt = (
  subscription: Awaited<ReturnType<typeof resolveCurrentSubscription>>
): string | null => {
  if (!subscription) {
    return null;
  }

  if (subscription.cancel_at) {
    return new Date(subscription.cancel_at * 1000).toISOString();
  }

  const currentPeriodEnd = subscription.items.data.reduce<number | null>((latestEnd, item) => {
    const itemPeriodEnd = item.current_period_end ?? null;

    if (itemPeriodEnd == null) {
      return latestEnd;
    }

    return latestEnd == null ? itemPeriodEnd : Math.max(latestEnd, itemPeriodEnd);
  }, null);

  return currentPeriodEnd ? new Date(currentPeriodEnd * 1000).toISOString() : null;
};

type TAutomaticTax = { enabled: true };

const TAX_LOCATION_REQUIRED_ERROR_CODE = "tax_location_required";

/**
 * Stripe Tax (VAT) for a paid subscription of this customer. Stripe rejects automatic tax when it
 * cannot place the customer, and the Free and Pro-trial subscriptions are created at signup, before
 * any billing address exists. So it is only turned on once Stripe reports a usable location (the
 * checkouts collect the billing address); `null` when there is none.
 */
const getAutomaticTaxForCustomer = async (customerId: string): Promise<TAutomaticTax | null> => {
  if (!stripeClient) return null;

  const customer = await stripeClient.customers.retrieve(customerId, { expand: ["tax"] });
  if (customer.deleted) return null;

  const status = customer.tax?.automatic_tax;
  // "not_collecting": located, but not in a country we're registered in — Stripe charges no tax.
  if (status === "supported" || status === "not_collecting") {
    return { enabled: true };
  }

  logger.warn({ customerId, status }, "Stripe cannot locate the customer for tax");
  return null;
};

/**
 * Automatic tax for a move onto a paid plan. Without a tax location the change would invoice without
 * VAT, so it is refused before anything is charged, canceled or rescheduled (ENG-4033).
 */
const requireAutomaticTaxForCustomer = async (customerId: string): Promise<TAutomaticTax> => {
  const automaticTax = await getAutomaticTaxForCustomer(customerId);
  if (!automaticTax) {
    throw new OperationNotAllowedError(TAX_LOCATION_REQUIRED_ERROR_CODE);
  }
  return automaticTax;
};

/** Automatic tax for a subscription moving to a paid plan; `null` when it's already on. */
const getMissingAutomaticTax = async (
  subscription: Pick<Stripe.Subscription, "automatic_tax">,
  customerId: string
): Promise<TAutomaticTax | null> => {
  if (subscription.automatic_tax?.enabled) return null;
  return requireAutomaticTaxForCustomer(customerId);
};

const ensureFreeSubscription = async (
  organizationId: string,
  customerId: string,
  subscriptionCount: number
): Promise<void> => {
  if (!stripeClient) return;
  const freeItems = await getCatalogItemsForPlan("free", "monthly");

  // subscriptionCount in the key: stable across concurrent calls (dedup), but bumps after a
  // cancellation so re-creation isn't blocked by the old key. The key keeps its Hobby-era name so a pod
  // still on the old code during a rollout can't create a second free subscription beside this one.
  await stripeClient.subscriptions.create(
    {
      customer: customerId,
      items: freeItems,
      metadata: { organizationId },
    },
    { idempotencyKey: `ensure-hobby-subscription-${organizationId}-${subscriptionCount}` }
  );
};

/**
 * Whether this email has already used a Pro trial, across all Stripe customers sharing it. Any trial counts:
 * only Pro is ever trialed, and a trial of the legacy Pro must not earn a second one on the Q4_26 Pro.
 */
const hasEmailUsedProTrial = async (email: string): Promise<boolean> => {
  if (!stripeClient) return false;

  const customers = await stripeClient.customers.list({
    email,
    limit: 100,
  });

  for (const customer of customers.data) {
    const subscriptions = await stripeClient.subscriptions.list({
      customer: customer.id,
      status: "all",
      limit: 100,
    });

    const hadProTrial = subscriptions.data.some((sub) => sub.trial_start != null);

    if (hadProTrial) return true;
  }

  return false;
};

/** The Pro trial lasts 7 days for everyone (ENG-7848). */
export const PRO_TRIAL_DAYS = 7;

export const createProTrialSubscription = async (
  organizationId: string,
  customerId: string
): Promise<void> => {
  if (!stripeClient) return;

  const customer = await stripeClient.customers.retrieve(customerId);
  if (!customer.deleted && customer.email) {
    const alreadyUsed = await hasEmailUsedProTrial(customer.email);
    if (alreadyUsed) {
      throw new OperationNotAllowedError("trial_already_used");
    }
  }

  // The trial ends on Free unless the org explicitly buys a plan, even with a card on file — see
  // buildFreeTrialEndParams.
  try {
    await stripeClient.subscriptions.create(
      {
        customer: customerId,
        items: await getCatalogItemsForPlan("pro", "monthly"),
        ...buildFreeTrialEndParams(getFreeTrialEndUnix(PRO_TRIAL_DAYS)),
        payment_settings: {
          save_default_payment_method: "on_subscription",
        },
        metadata: { organizationId },
      },
      { idempotencyKey: `create-pro-trial-${organizationId}` }
    );
  } catch (error) {
    // A repeated call reuses the idempotency key with a later trial_end, so Stripe rejects it instead of
    // replaying the first response. The trial that first call created is the result; return it as before.
    if (!(error instanceof Stripe.errors.StripeIdempotencyError)) throw error;
    if (!(await hasTrialSubscriptionForOrganization(organizationId, customerId))) throw error;
  }
};

const hasTrialSubscriptionForOrganization = async (
  organizationId: string,
  customerId: string
): Promise<boolean> => {
  if (!stripeClient) return false;
  const trialing = await stripeClient.subscriptions.list({
    customer: customerId,
    status: "trialing",
    limit: 20,
  });
  return trialing.data.some((subscription) => subscription.metadata?.organizationId === organizationId);
};

export const createPaidPlanCheckoutSession = async (input: {
  organizationId: string;
  customerId: string;
  plan: Exclude<TSellableCloudPlan, "free">;
  interval: TCloudBillingInterval;
  /** The caller's intent: a retry with the same key gets the same Checkout Session back. */
  idempotencyKey?: string;
}): Promise<string> => {
  if (!stripeClient) {
    throw new Error("Stripe is not configured");
  }

  const catalogItem = await getCatalogItemForPlan(input.plan, input.interval);
  const checkoutIntervals = new Set<Stripe.Price.Recurring.Interval>(
    [
      catalogItem.basePrice.recurring?.interval,
      catalogItem.responsePrice?.recurring?.interval,
      catalogItem.workflowRunsPrice?.recurring?.interval,
    ].filter((interval): interval is Stripe.Price.Recurring.Interval => interval != null)
  );

  if (checkoutIntervals.size > 1) {
    throw new OperationNotAllowedError("mixed_interval_checkout_unsupported");
  }

  const items = await getCatalogItemsForPlan(input.plan, input.interval);
  const session = await stripeClient.checkout.sessions
    .create(
      {
        mode: "subscription",
        customer: input.customerId,
        line_items: items,
        client_reference_id: input.organizationId,
        billing_address_collection: "required",
        // Charges VAT/sales tax from the billing address and tax ID collected below.
        automatic_tax: { enabled: true },
        tax_id_collection: {
          enabled: true,
          required: "if_supported",
        },
        customer_update: {
          address: "auto",
          name: "auto",
        },
        // Carries the purchased plan so the confirmation page can force a Stripe sync — the read-
        // through sync only refreshes a >5min-stale snapshot and would otherwise serve the old plan.
        success_url: `${WEBAPP_URL}/billing-confirmation?organizationId=${input.organizationId}&checkout_success=1&plan=${input.plan}`,
        cancel_url: `${WEBAPP_URL}/organizations/${input.organizationId}/settings/billing`,
        metadata: {
          organizationId: input.organizationId,
          targetPlan: input.plan,
          targetInterval: input.interval,
        },
        subscription_data: {
          metadata: {
            organizationId: input.organizationId,
          },
        },
      },
      ...intentRequestOptions(input.idempotencyKey, "checkout-session")
    )
    .catch((error: unknown) => {
      throw toBillingCurrencyConflictError(error);
    });

  if (!session.url) {
    throw new Error("Stripe did not return a Checkout Session URL");
  }

  return session.url;
};

const getRequiredActiveSubscription = async (
  organizationId: string,
  customerId: string
): Promise<NonNullable<Awaited<ReturnType<typeof resolveCurrentSubscription>>>> => {
  const subscription = await resolveCurrentSubscription(customerId);

  if (!subscription) {
    throw new ResourceNotFoundError("subscription", organizationId);
  }

  return subscription;
};

const clearPendingPlanState = async (
  organizationId: string,
  subscription: NonNullable<Awaited<ReturnType<typeof resolveCurrentSubscription>>>,
  idempotencyKey?: string
): Promise<void> => {
  if (!stripeClient) {
    return;
  }

  if (subscription.cancel_at_period_end) {
    await stripeClient.subscriptions.update(
      subscription.id,
      { cancel_at_period_end: false },
      ...intentRequestOptions(idempotencyKey, "clear-cancel-at-period-end")
    );
  }

  if (subscription.schedule) {
    const scheduleId =
      typeof subscription.schedule === "string" ? subscription.schedule : subscription.schedule.id;

    await stripeClient.subscriptionSchedules.release(
      scheduleId,
      { preserve_cancel_date: false },
      ...intentRequestOptions(idempotencyKey, "release-schedule")
    );
  }

  await updatePendingPlanChangeSnapshot(organizationId, null);
};

// When the prorated upgrade invoice needs 3D Secure, `clientSecret` carries the invoice
// PaymentIntent secret for on-session confirmation; otherwise both are null/false.
export type TUpgradePaymentConfirmation = {
  clientSecret: string | null;
  requiresAction: boolean;
};

// Invoice amount from Stripe (includes tax and metered usage, unlike the catalog list price). Shared
// by the trial-conversion and plain-upgrade previews. Returns null only when Stripe isn't configured;
// throws if Stripe can't price the invoice — callers needing a fallback must catch.
const previewFullConversionChargeCents = async (
  subscription: NonNullable<Awaited<ReturnType<typeof resolveCurrentSubscription>>>,
  customerId: string,
  targetPlan: Exclude<TSellableCloudPlan, "free">,
  targetInterval: TCloudBillingInterval
): Promise<{ amountDue: number; currency: string } | null> => {
  if (!stripeClient) return null;
  // A legacy EUR subscription is replaced rather than changed (see replaceSubscriptionInCatalogCurrency),
  // and Stripe can't preview the USD replacement while the EUR one is still active ("doesn't match the
  // invoice's currency"). Return null so the modal shows its amount-less copy.
  const targetCatalogItem = await getCatalogItemForPlan(targetPlan, targetInterval);
  if (isSubscriptionCurrencyMismatch(subscription.currency, targetCatalogItem.basePrice.currency)) {
    return null;
  }
  const targetItems = await getCatalogItemsForPlan(targetPlan, targetInterval);
  const existingDeletions = subscription.items.data.map((item) => ({ id: item.id, deleted: true as const }));
  // Mirrors the tax the upgrade will charge, so the amount shown includes VAT.
  const automaticTax = subscription.automatic_tax?.enabled
    ? { enabled: true as const }
    : await getAutomaticTaxForCustomer(customerId);
  const preview = await stripeClient.invoices.createPreview({
    customer: customerId,
    subscription: subscription.id,
    ...(automaticTax ? { automatic_tax: automaticTax } : {}),
    subscription_details: {
      items: [...existingDeletions, ...targetItems],
      proration_behavior: "always_invoice",
      // Only for trialing: ending the trial resets the cycle and bills a full period, so the preview
      // must mirror that. Never send it otherwise — trial_end re-anchors the billing cycle, which
      // would turn an ordinary mid-cycle proration into a full-period charge (matches the real update
      // in updateSubscriptionItemsImmediately, which sends no trial_end when not trialing).
      // cancel_at too: the real conversion clears the trial's cancel_at, and left in the preview Stripe
      // prorates the quote to it — a fraction of the full price the card is actually charged.
      ...(subscription.status === "trialing" ? { trial_end: "now" as const, cancel_at: "" as const } : {}),
    },
  });
  return { amountDue: preview.amount_due, currency: preview.currency };
};

// A charge Stripe refused for a card-level reason becomes a refusal the billing page names (3D Secure,
// declined, insufficient funds, expired) instead of a generic failure (ENG-2170). Off-session 3D Secure
// matters most under error_if_incomplete: the update rolls back, so no PaymentIntent survives to confirm.
const toCardRefusalError = (error: unknown): unknown => {
  const refusalReason = getCardRefusalReason(error);
  return refusalReason ? new OperationNotAllowedError(refusalReason) : error;
};

const updateSubscriptionItemsImmediately = async (
  subscription: NonNullable<Awaited<ReturnType<typeof resolveCurrentSubscription>>>,
  customerId: string,
  targetPlan: TSellableCloudPlan,
  targetInterval: TCloudBillingInterval,
  idempotencyKey?: string
): Promise<TUpgradePaymentConfirmation> => {
  if (!stripeClient) {
    return { clientSecret: null, requiresAction: false };
  }

  const targetItems = await getCatalogItemsForPlan(targetPlan, targetInterval);
  const existingDeletions = subscription.items.data.map((item) => ({
    id: item.id,
    deleted: true as const,
  }));
  const automaticTax = targetPlan === "free" ? null : await getMissingAutomaticTax(subscription, customerId);

  // Neither is a pending-update attribute, so set them in a separate plain update first. Tax goes on
  // before the item change so the upgrade invoice already carries it. A trial's cancel flag is left to
  // the conversion update below: clearing it here would also clear cancel_at before the charge, so a
  // declined card would lose the trial's Free fallback (that update's cancel_at "" clears both).
  const clearCancelAtPeriodEnd = subscription.cancel_at_period_end && subscription.status !== "trialing";
  if (clearCancelAtPeriodEnd || automaticTax) {
    await stripeClient.subscriptions.update(
      subscription.id,
      {
        ...(clearCancelAtPeriodEnd ? { cancel_at_period_end: false } : {}),
        ...(automaticTax ? { automatic_tax: automaticTax } : {}),
      },
      ...intentRequestOptions(idempotencyKey, "prepare-subscription")
    );
  }

  // Ends the trial and switches plans in a SINGLE update so the card is billed exactly once for the
  // target plan — two updates would double-invoice (trial-end bills the old plan, item change bills
  // the new one). error_if_incomplete charges synchronously and throws on decline, so a bad card
  // blocks the upgrade instead of granting access on an unpaid invoice.
  //
  // Trade-off: a card needing off-session 3DS also errors here (the update rolls back before the
  // browser can confirm, leaving no PaymentIntent) — translated into a distinct error via
  // toCardRefusalError so the UI can ask for a non-3DS card.
  //
  // Clearing cancel_at in this same update is what makes the purchase stick: the free trial is set to
  // cancel at trial_end (buildFreeTrialEndParams), and a decline rolls the whole update back, so a failed
  // purchase keeps that Free fallback. A trial that already expired is canceled, so this update fails
  // instead of billing it.
  if (subscription.status === "trialing") {
    try {
      await stripeClient.subscriptions.update(
        subscription.id,
        {
          items: [...existingDeletions, ...targetItems],
          trial_end: "now",
          cancel_at: "",
          proration_behavior: "always_invoice",
          payment_behavior: "error_if_incomplete",
        },
        ...intentRequestOptions(idempotencyKey, "subscription-items")
      );
    } catch (error) {
      throw toBillingCurrencyConflictError(toCardRefusalError(error));
    }
    return { clientSecret: null, requiresAction: false };
  }

  const updated = await stripeClient.subscriptions
    .update(
      subscription.id,
      {
        items: [...existingDeletions, ...targetItems],
        proration_behavior: "always_invoice",
        // Records a pending_update; the plan isn't granted until the invoice is paid (SCA-safe).
        // Only pending-update-supported attributes are allowed (no metadata/cancel_at_period_end).
        payment_behavior: "pending_if_incomplete",
      },
      ...intentRequestOptions(idempotencyKey, "subscription-items")
    )
    .catch((error: unknown) => {
      throw toBillingCurrencyConflictError(toCardRefusalError(error));
    });

  const invoiceId =
    typeof updated.latest_invoice === "string"
      ? updated.latest_invoice
      : (updated.latest_invoice?.id ?? null);

  if (!invoiceId) {
    return { clientSecret: null, requiresAction: false };
  }

  // In this API version the PI client secret lives on invoice.confirmation_secret (expand-only).
  const invoice = await stripeClient.invoices.retrieve(invoiceId, {
    expand: ["confirmation_secret"],
  });
  const clientSecret = invoice.confirmation_secret?.client_secret ?? null;

  return { clientSecret, requiresAction: clientSecret != null };
};

const getScheduleItemsForPlanChange = async (
  subscription: NonNullable<Awaited<ReturnType<typeof resolveCurrentSubscription>>>,
  targetPlan: TSellableCloudPlan,
  targetInterval: TCloudBillingInterval
) => {
  const currentItems = mapSubscriptionItemsToScheduleItems(subscription.items.data);
  const targetCatalogItem = await getCatalogItemForPlan(targetPlan, targetInterval);
  // A switch between monthly and yearly Pro keeps the extra workspaces, at the target interval's price.
  // Free has none, so a move to Free drops them.
  const extraWorkspaces = getExtraWorkspaceQuantity(subscription.items.data);
  const targetItems = mapSubscriptionItemsToScheduleItems([
    { price: targetCatalogItem.basePrice, quantity: 1 },
    ...(targetCatalogItem.responsePrice ? [{ price: targetCatalogItem.responsePrice }] : []),
    ...(targetCatalogItem.workflowRunsPrice ? [{ price: targetCatalogItem.workflowRunsPrice }] : []),
    ...(targetCatalogItem.workspacePrice && extraWorkspaces > 0
      ? [{ price: targetCatalogItem.workspacePrice, quantity: extraWorkspaces }]
      : []),
  ]);

  return { currentItems, targetItems };
};

const getOrCreatePlanChangeSchedule = async (
  subscription: NonNullable<Awaited<ReturnType<typeof resolveCurrentSubscription>>>,
  idempotencyKey?: string
) => {
  if (!stripeClient) {
    throw new Error("Stripe is not configured");
  }

  const existingScheduleId =
    typeof subscription.schedule === "string" ? subscription.schedule : subscription.schedule?.id;

  if (existingScheduleId) {
    return {
      schedule: await stripeClient.subscriptionSchedules.retrieve(existingScheduleId),
      createdSchedule: false,
    };
  }

  return {
    schedule: await stripeClient.subscriptionSchedules.create(
      {
        // Stripe rejects metadata when cloning from an existing subscription.
        from_subscription: subscription.id,
      },
      ...intentRequestOptions(idempotencyKey, "create-schedule")
    ),
    createdSchedule: true,
  };
};

const getCurrentSchedulePhase = (schedule: Stripe.SubscriptionSchedule) => {
  const currentPhase = schedule.current_phase;

  if (!currentPhase) {
    throw new Error(`Stripe subscription schedule ${schedule.id} has no current phase`);
  }

  if (!currentPhase.end_date) {
    throw new Error(
      `Stripe subscription schedule ${schedule.id} current phase has no end date; cannot schedule a plan change`
    );
  }

  return currentPhase;
};

const buildPlanChangePhases = (input: {
  currentPhase: { start_date: number; end_date: number };
  currentItems: Stripe.SubscriptionScheduleUpdateParams.Phase.Item[];
  targetItems: Stripe.SubscriptionScheduleUpdateParams.Phase.Item[];
  organizationId: string;
  targetPlan: TSellableCloudPlan;
  targetInterval: TCloudBillingInterval;
  automaticTax: TAutomaticTax | null;
}) => {
  const {
    currentPhase,
    currentItems,
    targetItems,
    organizationId,
    targetPlan,
    targetInterval,
    automaticTax,
  } = input;
  // Phases are rewritten whole, so a phase without it would switch automatic tax off at its start.
  const taxParams = automaticTax ? { automatic_tax: automaticTax } : {};

  return [
    {
      start_date: currentPhase.start_date,
      end_date: currentPhase.end_date,
      items: currentItems,
      ...taxParams,
    },
    {
      start_date: currentPhase.end_date,
      items: targetItems,
      ...taxParams,
      metadata: {
        organizationId,
        targetPlan,
        targetInterval,
      },
    },
  ];
};

const rollbackFailedPlanChangeScheduleUpdate = async (input: {
  organizationId: string;
  subscriptionId: string;
  scheduleId: string;
  createdSchedule: boolean;
  hadCancelAtPeriodEnd: boolean;
}) => {
  const { organizationId, subscriptionId, scheduleId, createdSchedule, hadCancelAtPeriodEnd } = input;

  if (!stripeClient) {
    return;
  }

  if (createdSchedule) {
    try {
      await stripeClient.subscriptionSchedules.release(scheduleId, {
        preserve_cancel_date: false,
      });
    } catch (releaseError) {
      logger.error(
        { error: releaseError, organizationId, scheduleId },
        "Failed to release newly created Stripe schedule after plan change update error"
      );
    }
  }

  if (!hadCancelAtPeriodEnd) {
    return;
  }

  try {
    await stripeClient.subscriptions.update(subscriptionId, {
      cancel_at_period_end: true,
    });
  } catch (restoreError) {
    logger.error(
      { error: restoreError, organizationId, subscriptionId },
      "Failed to restore Stripe cancel_at_period_end after plan change scheduling error"
    );
  }
};

const scheduleSubscriptionPlanChange = async (
  organizationId: string,
  customerId: string,
  subscription: NonNullable<Awaited<ReturnType<typeof resolveCurrentSubscription>>>,
  targetPlan: TSellableCloudPlan,
  targetInterval: TCloudBillingInterval,
  idempotencyKey?: string
): Promise<TOrganizationStripePendingChange> => {
  if (!stripeClient) {
    throw new Error("Stripe is not configured");
  }

  // A trial is converted or switched to Free immediately (switchOrganizationToCloudPlan), never
  // scheduled: a schedule phase would bill the trial early, and clearing cancel_at_period_end below would
  // also drop the trial's cancel_at Free fallback.
  if (subscription.status === "trialing") {
    throw new Error(`Refusing to schedule a plan change on trialing subscription ${subscription.id}`);
  }

  // Looked up before anything changes, so a failed lookup leaves the subscription as it was. A paid
  // target requires a tax location; a Free target is free, so it never blocks the downgrade.
  let automaticTax: TAutomaticTax | null;
  if (subscription.automatic_tax?.enabled) {
    automaticTax = { enabled: true };
  } else if (targetPlan === "free") {
    automaticTax = await getAutomaticTaxForCustomer(customerId);
  } else {
    automaticTax = await requireAutomaticTaxForCustomer(customerId);
  }

  const hadCancelAtPeriodEnd = subscription.cancel_at_period_end;
  if (hadCancelAtPeriodEnd) {
    await stripeClient.subscriptions.update(
      subscription.id,
      { cancel_at_period_end: false },
      ...intentRequestOptions(idempotencyKey, "schedule-clear-cancel-at-period-end")
    );
  }

  const { currentItems, targetItems } = await getScheduleItemsForPlanChange(
    subscription,
    targetPlan,
    targetInterval
  );
  const { schedule, createdSchedule } = await getOrCreatePlanChangeSchedule(subscription, idempotencyKey);
  const currentPhase = getCurrentSchedulePhase(schedule);

  let updatedSchedule: Stripe.SubscriptionSchedule;

  try {
    updatedSchedule = await stripeClient.subscriptionSchedules.update(
      schedule.id,
      {
        end_behavior: "release",
        metadata: {
          organizationId,
        },
        proration_behavior: "none",
        phases: buildPlanChangePhases({
          currentPhase,
          currentItems,
          targetItems,
          organizationId,
          targetPlan,
          targetInterval,
          automaticTax,
        }),
      },
      ...intentRequestOptions(idempotencyKey, "update-schedule")
    );
  } catch (error) {
    await rollbackFailedPlanChangeScheduleUpdate({
      organizationId,
      subscriptionId: subscription.id,
      scheduleId: schedule.id,
      createdSchedule,
      hadCancelAtPeriodEnd,
    });

    throw toBillingCurrencyConflictError(error);
  }

  const nextPhase = updatedSchedule.phases.find((phase) => phase.start_date >= currentPhase.end_date);
  if (!nextPhase) {
    throw new Error(`Stripe subscription schedule ${updatedSchedule.id} has no next phase`);
  }

  const pendingChange: TOrganizationStripePendingChange = {
    type: "plan_change",
    targetPlan,
    targetInterval: targetPlan === "free" ? "monthly" : targetInterval,
    effectiveAt: new Date(nextPhase.start_date * 1000).toISOString(),
  };

  await updatePendingPlanChangeSnapshot(organizationId, pendingChange);

  return pendingChange;
};

/**
 * Whether a payment method is on file: subscription default first, falling back to the customer
 * default so a card saved on the customer but not yet attached to the subscription still counts.
 */
const hasCollectedPaymentMethod = async (
  subscription: NonNullable<Awaited<ReturnType<typeof resolveCurrentSubscription>>>,
  customerId: string
): Promise<boolean> => {
  if (subscription.default_payment_method != null) {
    return true;
  }

  if (!stripeClient) {
    return false;
  }

  const customer = await stripeClient.customers.retrieve(customerId);
  if (customer.deleted) {
    return false;
  }

  return customer.invoice_settings?.default_payment_method != null;
};

/**
 * A Pro trial opting back to Free switches immediately: end the trial now and move to the
 * Free plan in a single update. Free costs nothing, so proration_behavior "none" keeps the switch
 * charge-free and no card is required. Scheduling instead (the paid-plan path) would strand the user
 * on a paid trial they explicitly left. Any stray schedule/cancel flag is cleared first so it can't
 * rebuild the Pro phase, and the pending-change snapshot is nulled.
 */
const switchTrialToFreeImmediately = async (
  organizationId: string,
  subscription: NonNullable<Awaited<ReturnType<typeof resolveCurrentSubscription>>>,
  idempotencyKey?: string
): Promise<void> => {
  if (!stripeClient) {
    throw new Error("Stripe is not configured");
  }

  if (subscription.schedule) {
    const scheduleId =
      typeof subscription.schedule === "string" ? subscription.schedule : subscription.schedule.id;
    await stripeClient.subscriptionSchedules.release(
      scheduleId,
      { preserve_cancel_date: false },
      ...intentRequestOptions(idempotencyKey, "hobby-release-schedule")
    );
  }

  // cancel_at_period_end isn't a pending-update attribute, so clear it in a separate plain update first.
  if (subscription.cancel_at_period_end) {
    await stripeClient.subscriptions.update(
      subscription.id,
      { cancel_at_period_end: false },
      ...intentRequestOptions(idempotencyKey, "hobby-clear-cancel-at-period-end")
    );
  }

  const freeItems = await getCatalogItemsForPlan("free", "monthly");
  const existingDeletions = subscription.items.data.map((item) => ({
    id: item.id,
    deleted: true as const,
  }));

  // trial_end "now" ends the trial and activates Free immediately; proration_behavior "none" keeps
  // the switch free (no early trial charge on the outgoing Pro items).
  //
  // The Pro trial was created with trial_settings.end_behavior.missing_payment_method "cancel"
  // (createProTrialSubscription), so ending the trial on a no-card org would CANCEL the subscription
  // instead of leaving it on Free — stranding a canceled subscriptionId that then breaks the next
  // upgrade. Free costs nothing, so override to "create_invoice": the trial ends into an active $0 Free
  // subscription with no payment method required. cancel_at is cleared too: it was the trial's Free
  // fallback, and left in place it would cancel this Free subscription at the old trial end.
  await stripeClient.subscriptions.update(
    subscription.id,
    {
      items: [...existingDeletions, ...freeItems],
      trial_end: "now",
      cancel_at: "",
      proration_behavior: "none",
      trial_settings: { end_behavior: { missing_payment_method: "create_invoice" } },
    },
    ...intentRequestOptions(idempotencyKey, "hobby-subscription-items")
  );

  await updatePendingPlanChangeSnapshot(organizationId, null);
};

type TActiveSubscription = NonNullable<Awaited<ReturnType<typeof resolveCurrentSubscription>>>;

const getPaymentMethodId = (
  paymentMethod: string | Stripe.PaymentMethod | null | undefined
): string | null => (typeof paymentMethod === "string" ? paymentMethod : (paymentMethod?.id ?? null));

/**
 * The card a replacement subscription will charge, checked BEFORE the legacy subscription is
 * canceled so a failure leaves it intact. The SCA flow (stripe.confirmCardPayment) and the
 * card-only setup checkout only support cards, so a saved non-card method (e.g. a EUR-only SEPA
 * mandate, which also can't pay in USD) is refused. Returns the subscription-level method to carry
 * over, or null when the card is the customer default (Stripe falls back to it on its own).
 */
const resolveReplacementCard = async (
  subscription: TActiveSubscription,
  customerId: string
): Promise<{ subscriptionPaymentMethodId: string | null }> => {
  if (!stripeClient) {
    throw new Error("Stripe is not configured");
  }

  const subscriptionPaymentMethodId = getPaymentMethodId(subscription.default_payment_method);
  let paymentMethodId = subscriptionPaymentMethodId;
  if (!paymentMethodId) {
    const customer = await stripeClient.customers.retrieve(customerId);
    paymentMethodId = customer.deleted
      ? null
      : getPaymentMethodId(customer.invoice_settings?.default_payment_method);
  }

  if (!paymentMethodId) {
    throw new OperationNotAllowedError("payment_method_required");
  }

  const paymentMethod = await stripeClient.paymentMethods.retrieve(paymentMethodId);
  if (paymentMethod.type !== "card") {
    throw new OperationNotAllowedError("card_payment_method_required");
  }
  // An old card on file is the likely case for these accounts. An expired one would be declined, the
  // replacement would stay incomplete, and the org would drop to Free — so ask for a new card instead.
  if (paymentMethod.card && isCardExpired(paymentMethod.card.exp_month, paymentMethod.card.exp_year)) {
    throw new OperationNotAllowedError("payment_method_required");
  }

  return { subscriptionPaymentMethodId };
};

// A card is valid through the last day of its expiry month.
const isCardExpired = (expMonth: number, expYear: number): boolean => {
  const now = new Date();
  const currentYear = now.getUTCFullYear();
  const currentMonth = now.getUTCMonth() + 1;
  return expYear < currentYear || (expYear === currentYear && expMonth < currentMonth);
};

/**
 * Stripe refuses a second currency on a customer that still has "an active subscription, subscription
 * schedule, discount, quote, or invoice item" in the first one. The replacement deals with the
 * subscription and its schedule; anything else would make the create fail AFTER the cancel — and
 * reconcile's Free create with it — leaving the org with no subscription. Refuse before the cancel
 * instead, so the legacy plan stays intact for support to move by hand.
 */
const assertNoOtherCurrencyBillingObjects = async (
  subscription: TActiveSubscription,
  customerId: string
): Promise<void> => {
  if (!stripeClient) return;

  const currency = subscription.currency.toLowerCase();
  const hasCurrency = (object: { currency: string | null }) => object.currency?.toLowerCase() === currency;

  const [
    customer,
    subscriptions,
    notStartedSchedules,
    pendingInvoiceItems,
    draftQuotes,
    openQuotes,
    draftInvoices,
    openInvoices,
  ] = await Promise.all([
    stripeClient.customers.retrieve(customerId, { expand: ["discount.source.coupon"] }),
    stripeClient.subscriptions.list({ customer: customerId, status: "all", limit: 100 }),
    stripeClient.subscriptionSchedules.list({ customer: customerId, scheduled: true, limit: 100 }),
    stripeClient.invoiceItems.list({ customer: customerId, pending: true, limit: 100 }),
    stripeClient.quotes.list({ customer: customerId, status: "draft", limit: 100 }),
    stripeClient.quotes.list({ customer: customerId, status: "open", limit: 100 }),
    stripeClient.invoices.list({ customer: customerId, status: "draft", limit: 100 }),
    stripeClient.invoices.list({ customer: customerId, status: "open", limit: 100 }),
  ]);

  // Only an amount-off coupon carries a currency; a percent-off one doesn't block. Unexpanded counts.
  const coupon = customer.deleted ? null : (customer.discount?.source.coupon ?? null);
  const lists = [
    subscriptions,
    notStartedSchedules,
    pendingInvoiceItems,
    draftQuotes,
    openQuotes,
    draftInvoices,
    openInvoices,
  ];
  const blockers = {
    // Each list reads one page; an unread page could hide a blocker, so fail closed on it.
    unreadPages: lists.some((list) => list.has_more),
    customerDiscount: typeof coupon === "string" || (!!coupon && hasCurrency(coupon)),
    customerBalance: !customer.deleted && customer.balance !== 0,
    // Another live subscription in this currency (an add-on, a second legacy plan) outlives the cancel.
    otherSubscriptions: subscriptions.data.filter(
      (other) =>
        other.id !== subscription.id && ACTIVE_SUBSCRIPTION_STATUSES.has(other.status) && hasCurrency(other)
    ).length,
    notStartedSchedules: notStartedSchedules.data.filter((schedule) =>
      schedule.phases.some((phase) => phase.currency?.toLowerCase() === currency)
    ).length,
    pendingInvoiceItems: pendingInvoiceItems.data.filter(hasCurrency).length,
    quotes: [...draftQuotes.data, ...openQuotes.data].filter(hasCurrency).length,
    invoices: [...draftInvoices.data, ...openInvoices.data].filter(hasCurrency).length,
  };

  if (
    blockers.unreadPages ||
    blockers.customerDiscount ||
    blockers.customerBalance ||
    blockers.otherSubscriptions > 0 ||
    blockers.notStartedSchedules > 0 ||
    blockers.pendingInvoiceItems > 0 ||
    blockers.quotes > 0 ||
    blockers.invoices > 0
  ) {
    logger.warn(
      { customerId, subscriptionId: subscription.id, currency, blockers },
      "Legacy subscription not replaced: the customer holds other billing in its currency"
    );
    throw new OperationNotAllowedError(BILLING_CURRENCY_CONFLICT_ERROR_CODE);
  }
};

// An incomplete replacement means its first invoice is unpaid (SCA or decline). Hand the invoice's
// PaymentIntent secret to the billing page to confirm on-session, like any other upgrade.
const getIncompleteSubscriptionConfirmation = async (
  organizationId: string,
  created: Stripe.Subscription
): Promise<TUpgradePaymentConfirmation> => {
  if (!stripeClient) {
    return { clientSecret: null, requiresAction: false };
  }

  logger.warn(
    { organizationId, subscriptionId: created.id },
    "Legacy subscription replacement is incomplete; its first invoice awaits payment confirmation"
  );

  const invoice =
    typeof created.latest_invoice === "string"
      ? await stripeClient.invoices.retrieve(created.latest_invoice, { expand: ["confirmation_secret"] })
      : created.latest_invoice;
  const clientSecret = invoice?.confirmation_secret?.client_secret ?? null;

  // Nothing to confirm, so the payment can't be completed here: never report the upgrade as applied.
  if (!clientSecret) {
    throw new OperationNotAllowedError("card_authentication_required");
  }

  return { clientSecret, requiresAction: true };
};

/**
 * Moves a free subscription billed in another currency than the catalog (a €0 legacy EUR plan) onto
 * the target plan by replacing it: cancel it, then create the target subscription in the catalog
 * currency (ENG-3370).
 *
 * Its items can't be swapped — Stripe rejects a USD price on a EUR subscription — and the new
 * subscription can't be created first: Stripe refuses a second currency on a customer while the EUR
 * one is active ("You cannot combine currencies on a single customer"). So the cancel has to come
 * first; everything that can fail without Stripe's help (catalog, card) is checked before it, and the
 * create follows immediately. If the create fails anyway, the org has no active subscription, which
 * reads as Free, and reconcile provisions the USD Free plan. The plan is €0 (see isFreeSubscription),
 * so canceling without proration or a final invoice forfeits nothing.
 *
 * Free is not created here: canceling and running reconcile lets ensureFreeSubscription create it
 * under the same idempotency key a concurrent reconcile (the subscription.deleted webhook) uses, so
 * the two can't provision two Free subscriptions.
 */
const replaceSubscriptionInCatalogCurrency = async (input: {
  organizationId: string;
  customerId: string;
  subscription: TActiveSubscription;
  targetPlan: TSellableCloudPlan;
  targetInterval: TCloudBillingInterval;
  idempotencyKey?: string;
}): Promise<TUpgradePaymentConfirmation> => {
  if (!stripeClient) {
    return { clientSecret: null, requiresAction: false };
  }

  const { organizationId, customerId, subscription, targetPlan, targetInterval, idempotencyKey } = input;
  const isFreeTarget = targetPlan === "free";
  const targetItems = await getCatalogItemsForPlan(targetPlan, targetInterval);
  const card = isFreeTarget ? null : await resolveReplacementCard(subscription, customerId);
  // Before the cancel: a failed lookup must not leave the org without its subscription.
  const automaticTax = isFreeTarget ? null : await requireAutomaticTaxForCustomer(customerId);
  await assertNoOtherCurrencyBillingObjects(subscription, customerId);

  // A schedule would keep driving the canceled subscription's phases; release it while it still can be.
  if (subscription.schedule) {
    const scheduleId =
      typeof subscription.schedule === "string" ? subscription.schedule : subscription.schedule.id;
    await stripeClient.subscriptionSchedules.release(
      scheduleId,
      { preserve_cancel_date: false },
      ...intentRequestOptions(idempotencyKey, "replace-release-schedule")
    );
  }

  await stripeClient.subscriptions.cancel(
    subscription.id,
    { invoice_now: false, prorate: false },
    ...intentRequestOptions(idempotencyKey, "replace-cancel-subscription")
  );
  await updatePendingPlanChangeSnapshot(organizationId, null);

  if (isFreeTarget) {
    await reconcileCloudStripeSubscriptionsForOrganization(organizationId);
    return { clientSecret: null, requiresAction: false };
  }

  let created: Stripe.Subscription;
  try {
    created = await stripeClient.subscriptions.create(
      {
        customer: customerId,
        items: targetItems,
        ...(automaticTax ? { automatic_tax: automaticTax } : {}),
        ...(card?.subscriptionPaymentMethodId
          ? { default_payment_method: card.subscriptionPaymentMethodId }
          : {}),
        // An unpaid first invoice leaves the subscription incomplete with its PaymentIntent open
        // instead of failing, so SCA can still be completed on-session.
        payment_behavior: "allow_incomplete",
        // Lets a repeated finalize tell this replacement from one for another plan or checkout.
        metadata: { organizationId, targetPlan, targetInterval, replacesSubscriptionId: subscription.id },
        expand: ["latest_invoice.confirmation_secret"],
      },
      // Per legacy subscription, not per target: two concurrent submits for different plans must
      // not both create a paid subscription.
      { idempotencyKey: `replace-subscription-${organizationId}-${subscription.id}` }
    );
  } catch (error) {
    logger.error(
      { error, organizationId, canceledSubscriptionId: subscription.id, targetPlan },
      "Legacy subscription canceled but replacement failed"
    );
    throw toBillingCurrencyConflictError(toCardRefusalError(error));
  }

  // A paid invoice still carries a confirmation secret, so only an incomplete subscription needs action.
  if (created.status !== "incomplete") {
    return { clientSecret: null, requiresAction: false };
  }

  return getIncompleteSubscriptionConfirmation(organizationId, created);
};

// Immediate upgrade / trial conversion: bills the full target-plan price via a single Stripe update,
// then clears any pending downgrade. Extracted from switchOrganizationToCloudPlan for Sonar's
// complexity budget.
const performImmediateUpgradeOrTrialConversion = async (input: {
  organizationId: string;
  customerId: string;
  subscription: NonNullable<Awaited<ReturnType<typeof resolveCurrentSubscription>>>;
  targetPlan: TSellableCloudPlan;
  targetInterval: TCloudBillingInterval;
  idempotencyKey?: string;
}): Promise<{
  mode: "immediate";
  pendingChange: null;
  clientSecret: string | null;
  requiresAction: boolean;
}> => {
  const { organizationId, customerId, subscription, targetPlan, targetInterval, idempotencyKey } = input;

  const confirmation = await updateSubscriptionItemsImmediately(
    subscription,
    customerId,
    targetPlan,
    targetInterval,
    idempotencyKey
  );

  // Supersedes any pending downgrade (e.g. a no-card-trial "Return to Free" via cancel_at_period_end,
  // no schedule) unconditionally: releases any schedule, undoes cancel_at_period_end, and nulls the
  // pending-change snapshot so a stale "Scheduled" badge can't survive the upgrade. Safe to repeat
  // even though updateSubscriptionItemsImmediately already cleared cancel_at_period_end for trialing.
  await clearPendingPlanState(organizationId, subscription, idempotencyKey);

  return {
    mode: "immediate",
    pendingChange: null,
    clientSecret: confirmation.clientSecret,
    requiresAction: confirmation.requiresAction,
  };
};

// Currency-mismatch branch of switchOrganizationToCloudPlan, extracted for Sonar's complexity budget.
const replaceSubscriptionForCloudPlan = async (
  input: {
    organizationId: string;
    customerId: string;
    targetPlan: TSellableCloudPlan;
    targetInterval: TCloudBillingInterval;
    idempotencyKey?: string;
  },
  subscription: TActiveSubscription
): Promise<{
  mode: "immediate";
  pendingChange: null;
  clientSecret: string | null;
  requiresAction: boolean;
}> => {
  // Replacing cancels without proration or a final invoice, which is only harmless for a €0 plan. A
  // paid subscription in another currency is left alone for support to move by hand.
  if (!isFreeSubscription(subscription.items.data)) {
    throw new OperationNotAllowedError(BILLING_CURRENCY_CONFLICT_ERROR_CODE);
  }

  const confirmation = await replaceSubscriptionInCatalogCurrency({ ...input, subscription });
  return { mode: "immediate", pendingChange: null, ...confirmation };
};

/**
 * Legacy replacements whose first invoice still awaits payment (see replaceSubscriptionInCatalogCurrency),
 * split into the one created for this checkout — same plan, interval and replaced subscription — and
 * any left behind by an abandoned attempt at another plan.
 */
const findIncompleteReplacementSubscriptions = async (input: {
  organizationId: string;
  customerId: string;
  targetPlan: TSellableCloudPlan;
  targetInterval: TCloudBillingInterval;
  replacesSubscriptionId?: string;
}): Promise<{ matching: Stripe.Subscription | null; stale: Stripe.Subscription[] }> => {
  if (!stripeClient) return { matching: null, stale: [] };
  // Incomplete subscriptions expire after 23 hours, so a customer never holds more than a few; read
  // Stripe's maximum page anyway, and refuse rather than guess if even that isn't all of them.
  const { data, has_more: hasMore } = await stripeClient.subscriptions.list({
    customer: input.customerId,
    status: "incomplete",
    limit: 100,
  });
  if (hasMore) {
    logger.warn(
      { organizationId: input.organizationId, customerId: input.customerId },
      "Too many incomplete subscriptions to match a pending replacement"
    );
    throw new OperationNotAllowedError(BILLING_CURRENCY_CONFLICT_ERROR_CODE);
  }
  const replacements = data.filter(
    (subscription) =>
      subscription.status === "incomplete" && subscription.metadata?.organizationId === input.organizationId
  );
  const isForThisCheckout = (subscription: Stripe.Subscription) =>
    subscription.metadata?.targetPlan === input.targetPlan &&
    subscription.metadata?.targetInterval === input.targetInterval &&
    (!input.replacesSubscriptionId ||
      subscription.metadata?.replacesSubscriptionId === input.replacesSubscriptionId);
  return {
    matching: replacements.find(isForThisCheckout) ?? null,
    stale: replacements.filter((subscription) => !isForThisCheckout(subscription)),
  };
};

/**
 * A retry after an abandoned 3D Secure — a reload of the add-card checkout or a second click on a
 * saved card — finds the legacy plan already canceled and, often, the Free the subscription.deleted
 * webhook created. Switching that Free would start a second paid subscription beside the unpaid
 * replacement. Hand back the matching replacement's confirmation instead, and cancel one for another
 * plan (voiding its open invoice) so it can't be paid later beside the plan chosen now.
 */
const settlePendingReplacements = async (input: {
  organizationId: string;
  customerId: string;
  targetPlan: TSellableCloudPlan;
  targetInterval: TCloudBillingInterval;
  replacesSubscriptionId?: string;
}): Promise<TUpgradePaymentConfirmation | null> => {
  const client = stripeClient;
  if (!client) return null;

  const { matching, stale } = await findIncompleteReplacementSubscriptions(input);
  if (matching) {
    return getIncompleteSubscriptionConfirmation(input.organizationId, matching);
  }
  await Promise.all(stale.map((replacement) => client.subscriptions.cancel(replacement.id)));
  return null;
};

/**
 * How a switch from the current plan to a plan of the current catalog applies.
 * - Custom and unknown plans skip the tier hierarchy: any switch off them applies immediately.
 * - Legacy Hobby reads as Free, so choosing Free keeps it (and its own limits): nothing changes.
 * - Another legacy plan moving to Pro at its own level or above (old Pro to Pro) applies immediately; a
 *   lower target (Scale to Pro, old Pro to Free) waits for the end of the period like any downgrade.
 */
const classifyCloudPlanSwitch = (
  current: TCloudPlanIdentity,
  currentInterval: TCloudBillingInterval | null,
  targetPlan: TSellableCloudPlan,
  targetInterval: TCloudBillingInterval
): { isImmediateUpgrade: boolean; isSameSelection: boolean } => {
  const isLegacy = isLegacyCloudPlanIdentity(current);
  const isNonStandardCurrentPlan = current.plan === "custom" || current.plan === "unknown";
  const targetLevel = CLOUD_PLAN_LEVEL[targetPlan];
  const currentLevel = CLOUD_PLAN_LEVEL[current.plan];

  const isSameSelection =
    (current.plan === "hobby" && targetPlan === "free") ||
    (!isLegacy &&
      current.plan === targetPlan &&
      (targetPlan === "free" || currentInterval === targetInterval));

  return {
    isImmediateUpgrade:
      isNonStandardCurrentPlan || targetLevel > currentLevel || (isLegacy && targetLevel === currentLevel),
    isSameSelection,
  };
};

export const switchOrganizationToCloudPlan = async (input: {
  organizationId: string;
  customerId: string;
  targetPlan: TSellableCloudPlan;
  targetInterval: TCloudBillingInterval;
  /** The legacy subscription a setup checkout was opened to replace, when there is one. */
  replacesSubscriptionId?: string;
  /**
   * The caller's intent (one click on a plan): each Stripe write the change makes is sent with this key
   * plus its step, so a retry of the same intent can't charge or schedule twice.
   */
  idempotencyKey?: string;
}): Promise<{
  mode: "immediate" | "scheduled";
  pendingChange: TOrganizationStripePendingChange | null;
  clientSecret?: string | null;
  requiresAction?: boolean;
}> => {
  const pendingConfirmation = await settlePendingReplacements(input);
  if (pendingConfirmation) {
    return { mode: "immediate", pendingChange: null, ...pendingConfirmation };
  }

  const subscription = await getRequiredActiveSubscription(input.organizationId, input.customerId);
  const { isImmediateUpgrade, isSameSelection } = classifyCloudPlanSwitch(
    resolveCloudPlanFromSubscription(subscription),
    resolveSubscriptionInterval(subscription),
    input.targetPlan,
    input.targetInterval
  );
  // Converting an active trial to any paid plan is a real state change even when the plan/interval
  // match what is being trialed (trial Pro -> paid Pro): it ends the trial and bills the card now.
  const isTrialConversion = subscription.status === "trialing" && input.targetPlan !== "free";

  // A same plan+interval selection is a no-op — except a trial conversion, which must still charge.
  if (isSameSelection && !isTrialConversion) {
    return { mode: "immediate", pendingChange: null, clientSecret: null, requiresAction: false };
  }

  // Legacy plans are €0 EUR subscriptions; any move onto the USD catalog — upgrade, Free or a would-be
  // scheduled downgrade — replaces the subscription immediately, as no item swap or schedule phase can
  // carry it.
  const targetCatalogItem = await getCatalogItemForPlan(input.targetPlan, input.targetInterval);
  if (isSubscriptionCurrencyMismatch(subscription.currency, targetCatalogItem.basePrice.currency)) {
    return replaceSubscriptionForCloudPlan(input, subscription);
  }

  // Trial -> Free switches immediately to Free (no schedule, no charge): the user
  // opted out of the paid trial, so there's nothing to keep them on until period end. Scheduling here
  // would also be unsafe — the scheduled path lacks the trial guard, so phase 1 would become a
  // billable Pro phase (charging the trial early). Correct regardless of card on file.
  if (subscription.status === "trialing" && input.targetPlan === "free") {
    await switchTrialToFreeImmediately(input.organizationId, subscription, input.idempotencyKey);
    return { mode: "immediate", pendingChange: null, clientSecret: null, requiresAction: false };
  }

  // No card on file: never convert a trial to billable — reject and route through add-card checkout instead.
  if (
    subscription.status === "trialing" &&
    !(await hasCollectedPaymentMethod(subscription, input.customerId))
  ) {
    throw new OperationNotAllowedError("payment_method_required");
  }

  if (isImmediateUpgrade || isTrialConversion) {
    return performImmediateUpgradeOrTrialConversion({
      organizationId: input.organizationId,
      customerId: input.customerId,
      subscription,
      targetPlan: input.targetPlan,
      targetInterval: input.targetInterval,
      idempotencyKey: input.idempotencyKey,
    });
  }

  const pendingChange = await scheduleSubscriptionPlanChange(
    input.organizationId,
    input.customerId,
    subscription,
    input.targetPlan,
    input.targetInterval,
    input.idempotencyKey
  );
  return { mode: "scheduled", pendingChange, clientSecret: null, requiresAction: false };
};

// Previews the invoice an immediate upgrade or trial conversion would generate; mirrors
// updateSubscriptionItemsImmediately so the amount matches the real charge (estimate — final invoice
// is authoritative). Returns null when Stripe can't price the invoice (it can fail on usage-based
// line items) — the modal then falls back to amount-less copy, never a fabricated number.
export const previewImmediateUpgradeCharge = async (input: {
  organizationId: string;
  customerId: string;
  targetPlan: Exclude<TSellableCloudPlan, "free">;
  targetInterval: TCloudBillingInterval;
}): Promise<{
  amountDue: number;
  currency: string;
} | null> => {
  if (!stripeClient) {
    return null;
  }

  const subscription = await getRequiredActiveSubscription(input.organizationId, input.customerId);

  return await previewFullConversionChargeCents(
    subscription,
    input.customerId,
    input.targetPlan,
    input.targetInterval
  ).catch((error: unknown) => {
    logger.warn(
      { error, organizationId: input.organizationId, targetPlan: input.targetPlan },
      "Upgrade invoice preview failed; the confirmation modal falls back to amount-less copy"
    );
    return null;
  });
};

export const undoPendingOrganizationPlanChange = async (
  organizationId: string,
  customerId: string
): Promise<void> => {
  const subscription = await getRequiredActiveSubscription(organizationId, customerId);
  // On a trial, both ways a downgrade can be pending would drop the trial's Free fallback when undone:
  // clearing cancel_at_period_end also clears cancel_at, and releasing a schedule can take its cancellation
  // with it. So release any schedule, then set cancel_at to the exact trial end — Stripe drops the flag and
  // the "Scheduled" banner, and the trial still ends on Free rather than billing a saved card.
  if (stripeClient && subscription.status === "trialing" && subscription.trial_end) {
    if (subscription.schedule) {
      const scheduleId =
        typeof subscription.schedule === "string" ? subscription.schedule : subscription.schedule.id;
      await stripeClient.subscriptionSchedules.release(scheduleId, { preserve_cancel_date: false });
    }
    await stripeClient.subscriptions.update(subscription.id, { cancel_at: subscription.trial_end });
    await updatePendingPlanChangeSnapshot(organizationId, null);
    return;
  }
  await clearPendingPlanState(organizationId, subscription);
};

const isValidSetupCheckoutUpgradeTarget = (
  targetPlan?: string
): targetPlan is Exclude<TSellableCloudPlan, "free"> => {
  return targetPlan === "pro";
};

export type TSetupCheckoutUpgradeResult = {
  mode: "immediate" | "scheduled";
  clientSecret: string | null;
  requiresAction: boolean;
  targetPlan: Exclude<TSellableCloudPlan, "free"> | null;
};

const NO_SETUP_UPGRADE: TSetupCheckoutUpgradeResult = {
  mode: "immediate",
  clientSecret: null,
  requiresAction: false,
  targetPlan: null,
};

const getStripeCreatedAt = (created: number): Date => new Date(created * 1000);

// Finalization runs as Stripe redirects back, right after the card is saved; a reload after a lost answer
// or a pending 3DS step comes soon after. Older sessions are not finalized (ENG-7090).
const SETUP_CHECKOUT_FINALIZE_WINDOW_MS = 60 * 60 * 1000;

/**
 * When the setup checkout completed. In setup mode Checkout creates the card's PaymentMethod as the
 * customer submits it, so its creation time is the completion time; a session started long before is
 * still accepted. Falls back to the session's own creation when the card is not expanded.
 */
const getSetupCheckoutCompletedAt = (session: Stripe.Checkout.Session): Date => {
  const setupIntent = session.setup_intent;
  const paymentMethod =
    setupIntent && typeof setupIntent !== "string" && setupIntent.payment_method
      ? setupIntent.payment_method
      : null;
  return getStripeCreatedAt(
    paymentMethod && typeof paymentMethod !== "string" ? paymentMethod.created : session.created
  );
};

/**
 * Claims a setup checkout for finalization by inserting its row. The primary key makes the claim atomic:
 * of two finalizes of one session, concurrent or not, only one inserts. False when it is already claimed.
 */
const claimSetupCheckout = async (organizationId: string, checkoutSessionId: string): Promise<boolean> => {
  try {
    await prisma.organizationSetupCheckout.create({ data: { checkoutSessionId, organizationId } });
    return true;
  } catch (error) {
    if (isUniqueConstraintError(error)) return false;
    throw error;
  }
};

/** Gives a claim back, so a reload can finalize the session again after a failure. */
const releaseSetupCheckout = async (organizationId: string, checkoutSessionId: string): Promise<void> => {
  await prisma.organizationSetupCheckout.deleteMany({ where: { checkoutSessionId, organizationId } });
};

// A PaymentIntent's client secret is "<payment intent id>_secret_<secret>".
const PAYMENT_INTENT_CLIENT_SECRET_PATTERN = /^(pi_[A-Za-z0-9]+)_secret_[A-Za-z0-9]+$/;

/** States in which the billing page can still show a payment's 3D Secure step. */
const AWAITING_AUTHENTICATION_STATUSES: ReadonlySet<Stripe.PaymentIntent.Status> = new Set([
  "requires_action",
  "requires_confirmation",
]);

/**
 * Keeps the claim of a setup checkout whose upgrade payment waits for 3D Secure, and records that payment, so
 * a reload shows the same step instead of finalizing again. Gives the claim back when the payment can't be
 * told from the client secret, so a reload can still finalize.
 */
const holdSetupCheckoutForAuthentication = async (
  organizationId: string,
  checkoutSessionId: string,
  clientSecret: string | null | undefined
): Promise<void> => {
  const pendingPaymentIntentId = clientSecret?.match(PAYMENT_INTENT_CLIENT_SECRET_PATTERN)?.[1];
  if (!pendingPaymentIntentId) {
    await releaseSetupCheckout(organizationId, checkoutSessionId);
    return;
  }
  await prisma.organizationSetupCheckout.update({
    where: { checkoutSessionId },
    data: { pendingPaymentIntentId },
  });
};

/**
 * Answers a reload of an already claimed setup checkout. Only one whose upgrade payment still waits for
 * 3D Secure, for this customer, gets that payment's secret back; the card and the plan are not touched again.
 */
const resumeClaimedSetupCheckout = async (
  client: Stripe,
  claim: { organizationId: string; checkoutSessionId: string; customerId: string },
  targetPlan: Exclude<TSellableCloudPlan, "free">
): Promise<TSetupCheckoutUpgradeResult> => {
  const row = await prisma.organizationSetupCheckout.findUnique({
    where: { checkoutSessionId: claim.checkoutSessionId },
    select: { organizationId: true, pendingPaymentIntentId: true },
  });
  if (row?.organizationId !== claim.organizationId || !row.pendingPaymentIntentId) {
    return NO_SETUP_UPGRADE;
  }

  const paymentIntent = await client.paymentIntents.retrieve(row.pendingPaymentIntentId);
  const paymentCustomerId =
    typeof paymentIntent.customer === "string" ? paymentIntent.customer : paymentIntent.customer?.id;
  if (
    paymentCustomerId !== claim.customerId ||
    !paymentIntent.client_secret ||
    !AWAITING_AUTHENTICATION_STATUSES.has(paymentIntent.status)
  ) {
    return NO_SETUP_UPGRADE;
  }

  return { mode: "immediate", clientSecret: paymentIntent.client_secret, requiresAction: true, targetPlan };
};

/**
 * Whether the customer's default card was saved after `paymentMethod` (or in the same second), e.g. by a
 * later checkout. A retried session must not put its older card back over it.
 */
const hasNewerDefaultCard = async (
  client: Stripe,
  customerId: string,
  paymentMethod: Stripe.PaymentMethod
): Promise<boolean> => {
  const customer = await client.customers.retrieve(customerId, {
    expand: ["invoice_settings.default_payment_method"],
  });
  if (!customer || customer.deleted) return false;
  const defaultCard = customer.invoice_settings?.default_payment_method;
  if (!defaultCard || typeof defaultCard === "string" || defaultCard.id === paymentMethod.id) return false;
  // `created` is in whole seconds: a different default card saved in the same second is kept.
  return defaultCard.created >= paymentMethod.created;
};

/**
 * Makes the card a setup checkout saved the customer's default, and the replaced subscription's, unless a
 * card saved after it is already the default.
 */
const attachSetupCheckoutCard = async (
  client: Stripe,
  session: Stripe.Checkout.Session,
  customerId: string
): Promise<void> => {
  const setupIntent =
    session.setup_intent && typeof session.setup_intent !== "string" ? session.setup_intent : null;
  const paymentMethod = setupIntent?.payment_method;
  const paymentMethodId = typeof paymentMethod === "string" ? paymentMethod : paymentMethod?.id;

  if (paymentMethod && typeof paymentMethod !== "string") {
    if (await hasNewerDefaultCard(client, customerId, paymentMethod)) return;
  }

  if (paymentMethodId) {
    await client.customers.update(customerId, {
      invoice_settings: { default_payment_method: paymentMethodId },
    });
    const subscriptionId = session.metadata?.subscriptionId;
    if (subscriptionId) {
      // A repeated finalize finds this (legacy) subscription already replaced and canceled; the card is
      // the customer default either way, and the plan switch then no-ops on the new subscription.
      await client.subscriptions
        .update(subscriptionId, { default_payment_method: paymentMethodId })
        .catch((error: unknown) => {
          if (!isCanceledSubscriptionUpdateError(error)) throw error;
        });
    }
  }
};

/** Attaches the card a claimed setup checkout saved, then applies the upgrade it carried. */
const applyClaimedSetupCheckout = async (
  client: Stripe,
  session: Stripe.Checkout.Session,
  upgrade: {
    organizationId: string;
    customerId: string;
    targetPlan: Exclude<TSellableCloudPlan, "free">;
    targetInterval: TCloudBillingInterval;
  }
) => {
  const { organizationId, customerId, targetPlan, targetInterval } = upgrade;
  await attachSetupCheckoutCard(client, session, customerId);
  return await switchOrganizationToCloudPlan({
    organizationId,
    customerId,
    targetPlan,
    targetInterval,
    replacesSubscriptionId: session.metadata?.subscriptionId,
  });
};

/**
 * Finalizes a completed setup-mode Checkout upgrade: attaches the saved card synchronously (no
 * webhook dependency), applies the upgrade, and returns any client_secret for 3DS completion.
 *
 * Each session is fulfilled once (ENG-7090), so replaying an old session cannot re-attach its card or
 * re-apply its plan change. A session completed more than an hour ago is a no-op. Otherwise the session is
 * claimed (`OrganizationSetupCheckout`) before anything changes, and a session already claimed is a no-op.
 * The claim is given back when finalizing fails, so a reload within the hour can finalize again. When the
 * payment still needs 3DS the claim stays and records that payment: a reload within the hour shows the same
 * 3DS step and changes nothing else.
 */
export const applySetupCheckoutUpgrade = async (input: {
  organizationId: string;
  checkoutSessionId: string;
}): Promise<TSetupCheckoutUpgradeResult> => {
  if (!stripeClient) return NO_SETUP_UPGRADE;

  const session = await stripeClient.checkout.sessions.retrieve(input.checkoutSessionId, {
    expand: ["setup_intent.payment_method"],
  });

  if (session.metadata?.organizationId !== input.organizationId) {
    throw new OperationNotAllowedError("checkout_session_mismatch");
  }
  if (session.mode !== "setup" || session.status !== "complete") {
    return NO_SETUP_UPGRADE;
  }

  const targetPlan = session.metadata?.targetPlan;
  if (!isValidSetupCheckoutUpgradeTarget(targetPlan)) {
    return NO_SETUP_UPGRADE;
  }
  const targetInterval: TCloudBillingInterval =
    session.metadata?.targetInterval === "yearly" ? "yearly" : "monthly";

  if (Date.now() - getSetupCheckoutCompletedAt(session).getTime() > SETUP_CHECKOUT_FINALIZE_WINDOW_MS) {
    logger.warn(
      { organizationId: input.organizationId, checkoutSessionId: session.id },
      "Ignoring finalize of a setup checkout older than the finalize window"
    );
    return NO_SETUP_UPGRADE;
  }

  const customerId = typeof session.customer === "string" ? session.customer : session.customer?.id;
  if (!customerId) {
    throw new ResourceNotFoundError("stripeCustomer", input.organizationId);
  }

  const billing = await ensureOrganizationBillingRecord(input.organizationId);
  if (billing?.stripeCustomerId !== customerId) {
    throw new OperationNotAllowedError("checkout_session_mismatch");
  }
  if (!(await claimSetupCheckout(input.organizationId, session.id))) {
    return await resumeClaimedSetupCheckout(
      stripeClient,
      { organizationId: input.organizationId, checkoutSessionId: session.id, customerId },
      targetPlan
    );
  }

  let result: Awaited<ReturnType<typeof switchOrganizationToCloudPlan>>;
  try {
    result = await applyClaimedSetupCheckout(stripeClient, session, {
      organizationId: input.organizationId,
      customerId,
      targetPlan,
      targetInterval,
    });
  } catch (error) {
    await releaseSetupCheckout(input.organizationId, session.id);
    throw error;
  }
  if (result.requiresAction) {
    await holdSetupCheckoutForAuthentication(input.organizationId, session.id, result.clientSecret);
  }

  return {
    mode: result.mode,
    clientSecret: result.clientSecret ?? null,
    requiresAction: result.requiresAction ?? false,
    targetPlan,
  };
};

const ensureOrganizationBillingRecord = async (
  organizationId: string
): Promise<TOrganizationBilling | null> => {
  const existingBilling = await prisma.organizationBilling.findUnique({
    where: { organizationId },
    select: ORGANIZATION_BILLING_SELECT,
  });

  if (existingBilling) {
    return mapBillingRecord(existingBilling);
  }

  const organizationExists = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { id: true },
  });

  if (!organizationExists) {
    return null;
  }

  const defaultBilling = getDefaultOrganizationBilling();
  const billing = await prisma.organizationBilling.upsert({
    where: { organizationId },
    update: {},
    create: {
      organizationId,
      stripeCustomerId: defaultBilling.stripeCustomerId,
      limits: defaultBilling.limits,
      usageCycleAnchor: defaultBilling.usageCycleAnchor,
    },
    select: ORGANIZATION_BILLING_SELECT,
  });

  return mapBillingRecord(billing);
};

/** Organization owner's user info, via the membership with role "owner". */
const getOrganizationOwner = async (
  organizationId: string
): Promise<{ id: string; email: string; name: string | null } | null> => {
  const membership = await prisma.membership.findFirst({
    where: { organizationId, role: "owner" },
    select: { user: { select: { id: true, email: true, name: true } } },
  });
  if (!membership) return null;
  return { id: membership.user.id, email: membership.user.email, name: membership.user.name };
};

export const ensureStripeCustomerForOrganization = async (
  organizationId: string
): Promise<{ customerId: string | null }> => {
  if (!IS_FORMBRICKS_CLOUD || !stripeClient) {
    return { customerId: null };
  }

  const organization = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { id: true, name: true },
  });

  if (!organization) {
    return { customerId: null };
  }

  const owner = await getOrganizationOwner(organization.id);
  if (!owner) {
    logger.error({ organizationId }, "Cannot set up Stripe customer: organization has no owner");
    return { customerId: null };
  }

  const { email: ownerEmail, name: ownerName } = owner;
  const customer = await stripeClient.customers.create(
    {
      name: ownerName ?? undefined,
      email: ownerEmail,
      metadata: { organizationId: organization.id, organizationName: organization.name },
    },
    { idempotencyKey: `ensure-customer-${organization.id}` }
  );

  const defaultBilling = getDefaultOrganizationBilling();

  // Upsert so the billing row exists and carries the resolved Stripe customer ID.
  await prisma.organizationBilling.upsert({
    where: { organizationId: organization.id },
    create: {
      organizationId: organization.id,
      stripeCustomerId: customer.id,
      limits: defaultBilling.limits,
      usageCycleAnchor: defaultBilling.usageCycleAnchor,
      stripe: { plan: "free", catalog: CURRENT_CLOUD_CATALOG, lastSyncedAt: new Date().toISOString() },
    },
    update: {
      stripeCustomerId: customer.id,
      stripe: { plan: "free", catalog: CURRENT_CLOUD_CATALOG, lastSyncedAt: new Date().toISOString() },
    },
  });

  await invalidateOrganizationBillingCache(organization.id);
  return { customerId: customer.id };
};

const shouldSkipStripeSyncForEvent = (
  existingStripeSnapshot: TOrganizationBilling["stripe"],
  event?: { id: string; created: number }
) => {
  const previousEventDate = getDateFromBilling(existingStripeSnapshot?.lastStripeEventCreatedAt ?? null);
  const incomingEventDate = event ? new Date(event.created * 1000) : null;

  if (event?.id && existingStripeSnapshot?.lastSyncedEventId === event.id) {
    return { shouldSkip: true as const, previousEventDate, incomingEventDate };
  }

  if (incomingEventDate && previousEventDate && incomingEventDate < previousEventDate) {
    return { shouldSkip: true as const, previousEventDate, incomingEventDate };
  }

  return { shouldSkip: false as const, previousEventDate, incomingEventDate };
};

const resolveEntitlementDrivenLimits = (
  organizationId: string,
  customerId: string,
  cloudPlan: TCloudBillingPlan,
  featureLookupKeys: string[],
  previousLimits: TOrganizationBilling["limits"],
  extraWorkspaces: number
) => {
  const workspaceLimitFromEntitlements = parseEntitlementLimit(featureLookupKeys, "workspace-limit-");
  const responsesIncludedFromEntitlements = parseEntitlementLimit(featureLookupKeys, "responses-included-");
  const workflowRunsIncludedFromEntitlements = parseEntitlementLimit(
    featureLookupKeys,
    "workflow-runs-included-"
  );

  // The plan's included number plus the extra workspaces bought on Pro (E6). Without the plan's entitlement
  // the previous limit is kept as it is: it already counts them.
  const workspacesLimit =
    workspaceLimitFromEntitlements === undefined
      ? (previousLimits?.workspaces ?? null)
      : getWorkspaceLimit(workspaceLimitFromEntitlements, extraWorkspaces);

  if (workspaceLimitFromEntitlements === undefined && previousLimits?.workspaces == null) {
    logger.warn(
      { organizationId, customerId, cloudPlan, featureLookupKeys },
      "No workspace limit entitlement found in Stripe entitlements; preserving previous workspaces limit"
    );
  }

  const responsesIncludedLimit =
    responsesIncludedFromEntitlements === undefined
      ? (previousLimits?.monthly?.responses ?? null)
      : responsesIncludedFromEntitlements;

  if (responsesIncludedFromEntitlements === undefined && previousLimits?.monthly?.responses == null) {
    logger.warn(
      { organizationId, customerId, cloudPlan, featureLookupKeys },
      "No responses included entitlement found in Stripe entitlements; preserving previous responses limit"
    );
  }

  // Absent workflow-runs entitlement resolves to null, NOT the previous value: unlike workspaces/
  // responses (present on every plan, so absence signals a bad read worth preserving against), this
  // entitlement only exists on plans with workflows — absence is the normal state, and preserving
  // would keep a stale included volume forever after a downgrade. A transient bad read self-heals
  // on the next sync; `unlimited` still parses to null upstream.
  const workflowRunsIncludedLimit = workflowRunsIncludedFromEntitlements ?? null;

  return {
    workspaces: workspacesLimit,
    monthly: {
      responses: responsesIncludedLimit,
      workflowRuns: workflowRunsIncludedLimit,
    },
  };
};

const resolvePendingPlanChange = (
  subscription: Awaited<ReturnType<typeof resolveCurrentSubscription>>,
  nextPhase: TNextSchedulePhase
): TOrganizationStripePendingChange | null => {
  const pendingChangeEffectiveAt = resolvePendingChangeEffectiveAt(subscription);

  const scheduledPlanChange = getPendingPlanChangeFromSchedule(subscription, nextPhase);
  if (scheduledPlanChange) {
    return scheduledPlanChange;
  }

  if (subscription?.cancel_at_period_end && pendingChangeEffectiveAt) {
    return {
      type: "plan_change" as const,
      targetPlan: "free" as const,
      targetInterval: "monthly" as const,
      effectiveAt: pendingChangeEffectiveAt,
    };
  }

  return null;
};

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

/** Adds extra workspaces now: Stripe charges the rest of the current period pro rata, then every invoice. */
const addExtraWorkspacesNow = async (input: {
  subscription: NonNullable<Awaited<ReturnType<typeof resolveCurrentSubscription>>>;
  customerId: string;
  workspacePriceId: string;
  quantity: number;
  idempotencyKey?: string;
}): Promise<void> => {
  const { subscription, customerId, workspacePriceId, quantity, idempotencyKey } = input;
  if (!stripeClient) return;

  // A lower number scheduled for the renewal is dropped: the schedule would undo this addition.
  await releaseSubscriptionSchedule(subscription, idempotencyKey);

  const automaticTax = await getMissingAutomaticTax(subscription, customerId);
  if (automaticTax) {
    await stripeClient.subscriptions.update(
      subscription.id,
      { automatic_tax: automaticTax },
      ...intentRequestOptions(idempotencyKey, "prepare-subscription")
    );
  }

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

  if (resolvePendingPlanChange(subscription, await getNextSchedulePhase(subscription))) {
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

  switch (change.type) {
    case "refused":
      throw new OperationNotAllowedError(change.reason);
    case "add":
      await addExtraWorkspacesNow({
        subscription,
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
};

type TSubscriptionLifecycleTransition = {
  startedPaidSubscription: boolean;
  canceledPaidSubscription: boolean;
  switchedPaidPlan: boolean;
};

const resolveSubscriptionLifecycleTransition = (
  existingStripeSnapshot: TOrganizationBilling["stripe"],
  subscription: Stripe.Subscription | null,
  subscriptionStatus: TOrganizationStripeSubscriptionStatus | null,
  cloudPlan: TCloudStripePlan
): TSubscriptionLifecycleTransition => {
  const wasPaidActive =
    existingStripeSnapshot?.subscriptionStatus === "active" && isPaidCloudPlan(existingStripeSnapshot?.plan);
  const isPaidActive = subscriptionStatus === "active" && isPaidCloudPlan(cloudPlan);
  const recoveredFromDunning =
    existingStripeSnapshot?.subscriptionStatus === "past_due" ||
    existingStripeSnapshot?.subscriptionStatus === "unpaid" ||
    existingStripeSnapshot?.subscriptionStatus === "paused";
  const wasPaidRecoverable =
    isPaidCloudPlan(existingStripeSnapshot?.plan) &&
    (existingStripeSnapshot?.subscriptionStatus === "active" || recoveredFromDunning);
  const subscriptionEnded =
    !subscription || subscriptionStatus === "canceled" || cloudPlan === "free" || cloudPlan === "hobby";

  return {
    startedPaidSubscription: isPaidActive && !wasPaidActive && !recoveredFromDunning,
    canceledPaidSubscription: wasPaidRecoverable && subscriptionEnded,
    // Plan switch within an active paid subscription (Pro <-> Scale, either direction).
    switchedPaidPlan: wasPaidActive && isPaidActive && existingStripeSnapshot?.plan !== cloudPlan,
  };
};

// Emit the paid-subscription lifecycle signal, keyed off the org owner so it ties to a person in
// PostHog (with the organization group for company attribution).
const emitSubscriptionLifecycleEvent = async (input: {
  organizationId: string;
  existingStripeSnapshot: TOrganizationBilling["stripe"];
  cloudPlan: TCloudStripePlan;
  billingInterval: TCloudBillingInterval | null;
  transition: TSubscriptionLifecycleTransition;
}): Promise<void> => {
  const { organizationId, existingStripeSnapshot, cloudPlan, billingInterval, transition } = input;
  const { startedPaidSubscription, canceledPaidSubscription, switchedPaidPlan } = transition;

  if (!startedPaidSubscription && !canceledPaidSubscription && !switchedPaidPlan) {
    return;
  }

  // Best-effort: the snapshot is already persisted, so a failure here must not reject the sync — a
  // retry would see no transition and permanently drop the event. Swallow and log instead.
  try {
    const owner = await getOrganizationOwner(organizationId);
    if (!owner) {
      return;
    }

    if (switchedPaidPlan) {
      capturePostHogEvent(
        owner.id,
        "subscription_updated",
        {
          previous_plan: existingStripeSnapshot?.plan ?? null,
          plan: cloudPlan,
          interval: billingInterval,
          organization_id: organizationId,
        },
        { organizationId }
      );
      return;
    }

    capturePostHogEvent(
      owner.id,
      startedPaidSubscription ? "subscription_started" : "subscription_canceled",
      {
        // On cancel the new snapshot has already dropped to Free or none, so report the prior plan.
        plan: startedPaidSubscription ? cloudPlan : (existingStripeSnapshot?.plan ?? null),
        interval: startedPaidSubscription ? billingInterval : (existingStripeSnapshot?.interval ?? null),
        organization_id: organizationId,
      },
      { organizationId }
    );
  } catch (error) {
    logger.error({ error, organizationId }, "Failed to emit subscription lifecycle event to PostHog");
  }
};

export const syncOrganizationBillingFromStripe = async (
  organizationId: string,
  event?: { id: string; created: number }
): Promise<TOrganizationBilling | null> => {
  if (!IS_FORMBRICKS_CLOUD || !stripeClient) {
    return null;
  }

  const billing = await ensureOrganizationBillingRecord(organizationId);
  if (!billing) {
    return null;
  }

  const customerId = billing.stripeCustomerId;
  if (!customerId) return billing;

  const existingStripeSnapshot = billing.stripe;
  const { shouldSkip, previousEventDate, incomingEventDate } = shouldSkipStripeSyncForEvent(
    existingStripeSnapshot,
    event
  );
  if (shouldSkip) {
    return billing;
  }

  const [subscription, featureLookupKeys] = await Promise.all([
    resolveCurrentSubscription(customerId),
    listAllActiveEntitlements(customerId),
  ]);

  const { plan: cloudPlan, catalog: cloudCatalog } = resolveCloudPlanFromSubscription(subscription);
  const billingInterval = resolveSubscriptionInterval(subscription);
  const subscriptionStatus = resolveSubscriptionStatus(subscription);
  const usageCycleAnchor = resolveUsageCycleAnchor(subscription);
  const nextSchedulePhase = await getNextSchedulePhase(subscription);
  const pendingChange = resolvePendingPlanChange(subscription, nextSchedulePhase);
  const extraWorkspaces = resolveExtraWorkspaces(subscription, nextSchedulePhase, pendingChange);
  // Matches the guard in switchOrganizationToCloudPlan: a card on the customer but not yet attached to
  // the subscription still counts, so the cached flag can't falsely block a card-backed org.
  const hasPaymentMethod = subscription ? await hasCollectedPaymentMethod(subscription, customerId) : false;

  const transition = resolveSubscriptionLifecycleTransition(
    existingStripeSnapshot,
    subscription,
    subscriptionStatus,
    cloudPlan
  );

  const limits = resolveEntitlementDrivenLimits(
    organizationId,
    customerId,
    cloudPlan,
    featureLookupKeys,
    billing.limits,
    extraWorkspaces.quantity
  );

  const updatedBilling: TOrganizationBilling = {
    stripeCustomerId: customerId,
    limits,
    usageCycleAnchor,
    stripe: {
      ...billing.stripe,
      plan: cloudPlan,
      catalog: cloudCatalog,
      interval: billingInterval,
      subscriptionStatus,
      subscriptionId: subscription?.id ?? null,
      hasPaymentMethod,
      features: featureLookupKeys,
      pendingChange,
      extraWorkspaces,
      // Clears the payment-failure banner only on a real settlement (webhook event or observed plan
      // change) — a staleness-triggered read-through sync must not silently dismiss a failure.
      paymentAttemptError:
        event ||
        cloudPlan !== existingStripeSnapshot?.plan ||
        cloudCatalog !== (existingStripeSnapshot?.catalog ?? null)
          ? null
          : (existingStripeSnapshot?.paymentAttemptError ?? null),
      lastStripeEventCreatedAt: toIsoStringOrNull(incomingEventDate ?? previousEventDate),
      lastSyncedAt: new Date().toISOString(),
      lastSyncedEventId: event?.id ?? existingStripeSnapshot?.lastSyncedEventId ?? null,
      trialStart: subscription?.trial_start
        ? new Date(subscription.trial_start * 1000).toISOString()
        : (existingStripeSnapshot?.trialStart ?? null),
      trialEnd: subscription?.trial_end
        ? new Date(subscription.trial_end * 1000).toISOString()
        : (existingStripeSnapshot?.trialEnd ?? null),
      trialEndsOnHobby: hasFreeTrialFallback(subscription),
    },
  };

  await prisma.organizationBilling.update({
    where: { organizationId },
    data: {
      stripeCustomerId: updatedBilling.stripeCustomerId,
      limits: updatedBilling.limits,
      usageCycleAnchor: updatedBilling.usageCycleAnchor,
      stripe: updatedBilling.stripe,
    },
  });

  await invalidateOrganizationBillingCache(organizationId);

  // Keep the PostHog organization group's plan facts current on every sync (ENG-2851). The daily
  // workflows snapshot refreshes them too, but a plan change should be breakdown-able the same day.
  // Additive merge: `name` and `email_domain` set at signup stay untouched. Never throws.
  groupIdentifyPostHog("organization", organizationId, {
    plan: cloudPlan,
    billing_interval: billingInterval,
    subscription_status: subscriptionStatus,
    has_payment_method: hasPaymentMethod,
  });

  await emitSubscriptionLifecycleEvent({
    organizationId,
    existingStripeSnapshot,
    cloudPlan,
    billingInterval,
    transition,
  });

  return updatedBilling;
};

/**
 * `syncOrganizationBillingFromStripe` holding the organization's billing lock (billing-lock.ts), so it never
 * runs beside another sync or a plan change and writes an older Stripe snapshot after theirs. It waits up to
 * `waitMs` for the lock (none by default). While another holder keeps it past that, `whenBusy` decides:
 * `"readStored"` (the default, for a caller that polls) answers the stored snapshot, which that holder is
 * about to refresh; `"syncUnlocked"` (the Stripe webhook, whose delivery must never fail or hang on the lock)
 * syncs anyway and logs at warn that it did. Without Redis it syncs unlocked. Never call it while already
 * holding the lock: it would find its own lock taken.
 */
export const syncOrganizationBillingFromStripeExclusively = async (
  organizationId: string,
  {
    event,
    waitMs = 0,
    whenBusy = "readStored",
  }: {
    event?: { id: string; created: number };
    waitMs?: number;
    whenBusy?: "readStored" | "syncUnlocked";
  } = {}
): Promise<TOrganizationBilling | null> => {
  if (!IS_FORMBRICKS_CLOUD || !stripeClient) {
    return null;
  }

  const lock = await acquireOrganizationBillingLock(organizationId, {
    ttlMs: BILLING_SYNC_LOCK_TTL_MS,
    waitMs,
  });
  if (lock.status === "busy") {
    if (whenBusy === "readStored") return await getOrganizationBillingFromDatabase(organizationId);
    logger.warn(
      { organizationId, eventId: event?.id, waitMs },
      "Organization billing lock still busy; syncing from Stripe without it"
    );
    return await syncOrganizationBillingFromStripe(organizationId, event);
  }
  if (lock.status === "unavailable") {
    return await syncOrganizationBillingFromStripe(organizationId, event);
  }

  try {
    return await syncOrganizationBillingFromStripe(organizationId, event);
  } finally {
    await lock.release();
  }
};

/**
 * Optimistically adds a feature lookup key to stripe.features right after a subscription change
 * (e.g. starting a trial), so the next render sees it before Stripe's entitlements API propagates.
 * Only the features array is mutated — everything else is preserved verbatim; the subsequent
 * customer.subscription.created webhook re-syncs the full snapshot and converges on the same value.
 */
export const addOptimisticBillingFeature = async (organizationId: string, feature: string): Promise<void> => {
  const billing = await getOrganizationBillingFromDatabase(organizationId);
  if (!billing?.stripe) return;

  const currentFeatures = billing.stripe.features ?? [];
  if (currentFeatures.includes(feature)) return;

  const updatedStripe = {
    ...billing.stripe,
    features: [...currentFeatures, feature],
  };

  await prisma.organizationBilling.update({
    where: { organizationId },
    data: { stripe: updatedStripe },
  });

  await invalidateOrganizationBillingCache(organizationId);
};

/**
 * Set (or clear, via `null`) the payment-failure banner on the billing page.
 * Preserves the rest of the stripe snapshot and invalidates the billing cache.
 */
export const setOrganizationPaymentAttemptError = async (
  organizationId: string,
  paymentAttemptError: TOrganizationStripeBilling["paymentAttemptError"],
  event?: { id: string; created: number }
): Promise<void> => {
  const billing = await ensureOrganizationBillingRecord(organizationId);
  if (!billing) return;

  // Idempotency: ignore a replayed/out-of-order event older than the last processed one, so
  // a stale payment_intent webhook can't resurrect a banner a newer sync already resolved.
  if (event) {
    const lastEventDate = getDateFromBilling(billing.stripe?.lastStripeEventCreatedAt ?? null);
    if (lastEventDate && new Date(event.created * 1000) < lastEventDate) {
      return;
    }
  }

  const nextStripeSnapshot = billing.stripe ? { ...billing.stripe } : {};

  await prisma.organizationBilling.update({
    where: { organizationId },
    data: {
      stripe: {
        ...nextStripeSnapshot,
        paymentAttemptError,
        lastSyncedAt: new Date().toISOString(),
      },
    },
  });

  await invalidateOrganizationBillingCache(organizationId);
};

const isSnapshotStale = (billing: TOrganizationBilling | null): boolean => {
  const lastSyncedAt = getDateFromBilling(billing?.stripe?.lastSyncedAt ?? null);
  if (!lastSyncedAt) return true;
  return Date.now() - lastSyncedAt.getTime() > BILLING_SYNC_STALE_MS;
};

const getOrganizationBillingFromDatabase = async (
  organizationId: string
): Promise<TOrganizationBilling | null> => {
  return await ensureOrganizationBillingRecord(organizationId);
};

export const getOrganizationBillingWithReadThroughSync = async (
  organizationId: string
): Promise<TOrganizationBilling | null> => {
  if (!IS_FORMBRICKS_CLOUD) {
    // Self-hosted does not need Stripe read-through sync or Redis-backed billing cache.
    return await getOrganizationBillingFromDatabase(organizationId);
  }

  const cachedBilling = await cache.withCacheNullable(
    async () => await getOrganizationBillingFromDatabase(organizationId),
    getBillingCacheKey(organizationId),
    BILLING_SYNC_STALE_MS
  );

  if (!cachedBilling?.stripeCustomerId) {
    return cachedBilling;
  }

  if (!isSnapshotStale(cachedBilling)) {
    return cachedBilling;
  }

  // Refresh in the background and serve the cached snapshot now (ENG-2040): this runs on hot render paths
  // (the workspace layout, link surveys, entitlement checks), which must never wait on Stripe or perform
  // the OrganizationBilling write. The snapshot served is at most one stale cycle old, and the refresh
  // invalidates the billing cache when it lands, so the next read gets the synced snapshot.
  //
  // Single-flight the refresh: withCache does NOT dedupe concurrent callers, so without this a burst of
  // requests for the same org would each start the Stripe sync + write — a thundering herd and a deadlock
  // surface (ENG-2038). Only the lock winner refreshes; everyone else (incl. the Redis-unavailable case)
  // just serves the snapshot. The lock is the one explicit syncs and plan changes take too
  // (billing-lock.ts), so a refresh never runs beside them; it is given back once the sync settles. The
  // write is idempotent (Stripe is the source of truth, last-write-wins on one row), so a sync that
  // outlives the lease can't corrupt data.
  const lock = await acquireOrganizationBillingLock(organizationId, { ttlMs: BILLING_SYNC_LOCK_TTL_MS });
  if (lock.status === "acquired") {
    void syncOrganizationBillingFromStripe(organizationId)
      .catch((error: unknown) => {
        logger.warn(
          { ...loggableError(error), organizationId },
          "Failed to refresh billing snapshot from Stripe"
        );
      })
      .finally(() => void lock.release());
  }

  return cachedBilling;
};

/**
 * Cancels all active subscriptions after org deletion but keeps the Stripe customer itself, so trial
 * history is preserved and the same email can't claim a free trial again.
 */
export const cleanupStripeCustomer = async (stripeCustomerId: string): Promise<void> => {
  if (!stripeClient) return;

  const subscriptions = await stripeClient.subscriptions.list({
    customer: stripeCustomerId,
    status: "all",
    limit: 100,
  });

  await Promise.all(
    subscriptions.data
      .filter((sub) => ACTIVE_SUBSCRIPTION_STATUSES.has(sub.status))
      .map((sub) => stripeClient!.subscriptions.cancel(sub.id, { prorate: false }))
  );
};

export const findOrganizationIdByStripeCustomerId = async (customerId: string): Promise<string | null> => {
  const billing = await prisma.organizationBilling.findUnique({
    where: {
      stripeCustomerId: customerId,
    },
    select: {
      organizationId: true,
    },
  });

  return billing?.organizationId ?? null;
};

export const reconcileCloudStripeSubscriptionsForOrganization = async (
  organizationId: string
): Promise<void> => {
  const client = stripeClient;
  if (!IS_FORMBRICKS_CLOUD || !client) return;

  const billing = await getOrganizationBillingFromDatabase(organizationId);
  const customerId = billing?.stripeCustomerId;
  if (!customerId) return;

  const subscriptions = await client.subscriptions.list({
    customer: customerId,
    status: "all",
    limit: 20,
  });
  const subscriptionsWithProducts = await hydrateSubscriptionProducts(subscriptions.data);

  const activeSubscriptions = subscriptionsWithProducts.filter((subscription) =>
    ACTIVE_SUBSCRIPTION_STATUSES.has(subscription.status)
  );

  const subscriptionsWithPlanLevel = activeSubscriptions.map((subscription) => ({
    subscription,
    planLevel: getSubscriptionTopPlanLevel(subscription),
  }));

  const unknownPlanSubscriptions = subscriptionsWithPlanLevel.filter(
    ({ planLevel }) => planLevel === CLOUD_PLAN_LEVEL.unknown
  );
  if (unknownPlanSubscriptions.length > 0) {
    logger.warn(
      {
        organizationId,
        subscriptionIds: unknownPlanSubscriptions.map(({ subscription }) => subscription.id),
      },
      "Found subscriptions with unknown plan level during reconciliation"
    );
  }

  const hasPaidOrTrialSubscription = subscriptionsWithPlanLevel.some(
    ({ planLevel }) => planLevel > CLOUD_PLAN_LEVEL.free || planLevel === CLOUD_PLAN_LEVEL.unknown
  );

  if (hasPaidOrTrialSubscription) {
    const freeSubscriptions = subscriptionsWithPlanLevel.filter(
      ({ planLevel }) => planLevel === CLOUD_PLAN_LEVEL.free
    );

    await Promise.all(
      freeSubscriptions.map(async ({ subscription }) => {
        try {
          await client.subscriptions.cancel(subscription.id, {
            prorate: false,
          });
        } catch (err) {
          if (
            err instanceof Stripe.errors.StripeInvalidRequestError &&
            err.statusCode === 404 &&
            err.code === "resource_missing"
          ) {
            logger.warn(
              { subscriptionId: subscription.id, organizationId },
              "Subscription already deleted, skipping cancel"
            );
            return;
          }
          throw err;
        }
      })
    );
    return;
  }

  if (subscriptionsWithPlanLevel.length === 0) {
    // Re-check active subscriptions to guard against concurrent reconciliation calls
    // (e.g. webhook + bootstrap) both seeing 0 and creating duplicate hobbies.
    const freshSubscriptions = await client.subscriptions.list({
      customer: customerId,
      status: "all",
      limit: 20,
    });

    const freshActive = freshSubscriptions.data.filter((sub) => ACTIVE_SUBSCRIPTION_STATUSES.has(sub.status));

    if (freshActive.length === 0) {
      await ensureFreeSubscription(organizationId, customerId, freshSubscriptions.data.length);
    }
  }
};

export const ensureCloudStripeSetupForOrganization = async (organizationId: string): Promise<void> => {
  if (!IS_FORMBRICKS_CLOUD || !stripeClient) return;
  await ensureStripeCustomerForOrganization(organizationId);
  await reconcileCloudStripeSubscriptionsForOrganization(organizationId);
  await syncOrganizationBillingFromStripe(organizationId);
};
