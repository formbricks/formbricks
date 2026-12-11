import "server-only";
import Stripe from "stripe";
import type {
  TCloudBillingCatalog,
  TCloudBillingInterval,
  TCloudBillingPlan,
} from "@formbricks/types/organizations";
import { CURRENT_CLOUD_CATALOG } from "./cloud-plan";
import type { TSellableCloudPlan } from "./stripe-billing-catalog";

export const CLOUD_PLAN_LEVEL = {
  free: 0,
  hobby: 0,
  pro: 1,
  scale: 2,
  custom: 3,
  unknown: -1,
} as const satisfies Record<TCloudBillingPlan, number>;

export type TCloudStripePlan = keyof typeof CLOUD_PLAN_LEVEL;

export { CURRENT_CLOUD_CATALOG };

/**
 * Which plan a Stripe product or price is, and from which catalog. `catalog: null` is a legacy plan: an old
 * product tagged `formbricks_plan` (Hobby, the old Pro, Scale, custom deals), which keeps its features and
 * limits.
 */
export type TCloudPlanIdentity = {
  plan: TCloudStripePlan;
  catalog: TCloudBillingCatalog | null;
};

const UNKNOWN_PLAN: TCloudPlanIdentity = { plan: "unknown", catalog: null };

// `formbricks_catalog_plan` of the current catalog. The Pro license is sold for self-hosting, so on Cloud it is
// no plan; the contract marker is a custom deal (ADR 0104 reads the contract from its feature, not from here).
const CATALOG_PLAN_TO_CLOUD_PLAN: Record<string, TCloudStripePlan> = {
  free: "free",
  pro: "pro",
  contract: "custom",
};

const LEGACY_PLAN_METADATA_TO_PLAN: Record<string, TCloudStripePlan> = {
  hobby: "hobby",
  pro: "pro",
  scale: "scale",
  custom: "custom",
};

type TMetadata = Stripe.Metadata | null | undefined;
/** A price's `product` as Stripe returns it: an id, the expanded product, or a deleted one. */
type TStripeProductRef = string | Stripe.Product | Stripe.DeletedProduct | null | undefined;

const getIdentityFromMetadata = (metadata: TMetadata): TCloudPlanIdentity | null => {
  const catalog = metadata?.formbricks_catalog;
  if (catalog) {
    const plan =
      catalog === CURRENT_CLOUD_CATALOG
        ? CATALOG_PLAN_TO_CLOUD_PLAN[metadata?.formbricks_catalog_plan ?? ""]
        : undefined;
    return plan ? { plan, catalog: CURRENT_CLOUD_CATALOG } : UNKNOWN_PLAN;
  }

  const legacyPlan = metadata?.formbricks_plan;
  if (legacyPlan) {
    const plan = LEGACY_PLAN_METADATA_TO_PLAN[legacyPlan];
    return plan ? { plan, catalog: null } : UNKNOWN_PLAN;
  }

  return null;
};

const getProductMetadata = (product: TStripeProductRef): TMetadata => {
  if (!product || typeof product === "string" || product.deleted) {
    return null;
  }

  return product.metadata;
};

export const getCloudPlanIdentityFromProduct = (product: TStripeProductRef): TCloudPlanIdentity =>
  getIdentityFromMetadata(getProductMetadata(product)) ?? UNKNOWN_PLAN;

type TPlanTag = "formbricks_catalog" | "formbricks_catalog_plan" | "formbricks_plan";
const PLAN_TAGS: readonly TPlanTag[] = ["formbricks_catalog", "formbricks_catalog_plan", "formbricks_plan"];

/**
 * One plan tag of a price: the price's own, else its product's (Stripe copies product metadata onto
 * neither). Read tag by tag, so a price can override one tag and inherit the rest. The catalog
 * (`getCatalogPlanFromPrice`) and the plan identity both read tags through this.
 */
export const getPricePlanTag = (
  price: Pick<Stripe.Price, "metadata" | "product">,
  tag: TPlanTag
): string | undefined => price.metadata?.[tag] ?? getProductMetadata(price.product)?.[tag];

/** The plan identity of a price, from its tags read through `getPricePlanTag`. */
export const getCloudPlanIdentityFromPrice = (
  price: Pick<Stripe.Price, "metadata" | "product"> | null | undefined
): TCloudPlanIdentity => {
  if (!price) return UNKNOWN_PLAN;
  const metadata: Record<string, string> = {};
  for (const tag of PLAN_TAGS) {
    const value = getPricePlanTag(price, tag);
    if (value) metadata[tag] = value;
  }
  return getIdentityFromMetadata(metadata) ?? UNKNOWN_PLAN;
};

export const getCloudPlanFromProduct = (product: TStripeProductRef): TCloudStripePlan =>
  getCloudPlanIdentityFromProduct(product).plan;

const isLegacyCloudPlanIdentity = ({ plan, catalog }: TCloudPlanIdentity): boolean =>
  catalog !== CURRENT_CLOUD_CATALOG && (plan === "hobby" || plan === "pro" || plan === "scale");

/**
 * How a switch from the current plan to a plan of the current catalog applies.
 * - Custom and unknown plans skip the tier hierarchy: any switch off them applies immediately.
 * - Legacy Hobby reads as Free, so choosing Free keeps it (and its own limits): nothing changes.
 * - Another legacy plan moving to Pro at its own level or above (old Pro to Pro) applies immediately; a
 *   lower target (Scale to Pro, old Pro to Free) waits for the end of the period like any downgrade.
 */
export const classifyCloudPlanSwitch = (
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
