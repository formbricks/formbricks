import "server-only";
import Stripe from "stripe";
import type { TCloudBillingCatalog, TCloudBillingPlan } from "@formbricks/types/organizations";
import { CURRENT_CLOUD_CATALOG } from "./cloud-plan";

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
// no plan; the contract marker is a custom deal (ADR 0071 reads the contract from its feature, not from here).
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

const getProductMetadata = (
  product: string | Stripe.Product | Stripe.DeletedProduct | null | undefined
): TMetadata => {
  if (!product || typeof product === "string" || product.deleted) {
    return null;
  }

  return product.metadata;
};

export const getCloudPlanIdentityFromProduct = (
  product: string | Stripe.Product | Stripe.DeletedProduct | null | undefined
): TCloudPlanIdentity => getIdentityFromMetadata(getProductMetadata(product)) ?? UNKNOWN_PLAN;

/** A price's own tags first, then its product's (Stripe copies product metadata onto neither). */
export const getCloudPlanIdentityFromPrice = (
  price: Pick<Stripe.Price, "metadata" | "product"> | null | undefined
): TCloudPlanIdentity => {
  if (!price) return UNKNOWN_PLAN;
  return getIdentityFromMetadata(price.metadata) ?? getCloudPlanIdentityFromProduct(price.product);
};

export const getCloudPlanFromProduct = (
  product: string | Stripe.Product | Stripe.DeletedProduct | null | undefined
): TCloudStripePlan => getCloudPlanIdentityFromProduct(product).plan;
