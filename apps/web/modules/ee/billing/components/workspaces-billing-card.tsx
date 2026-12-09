import "server-only";
import type { TOrganizationBilling } from "@formbricks/types/organizations";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { getFeatureAccessMap } from "@/modules/entitlements/lib/feature-access";
import type { TStripeBillingCatalogDisplay } from "../lib/stripe-billing-catalog";
import { canBuyExtraWorkspaces, getWorkspacesCardModel } from "../lib/workspace-add-on";
import { WorkspacesCard } from "./workspaces-card";

/**
 * Billing › Workspaces (ENG-7576), ready to place on the billing page: reads whether the organization can
 * buy extra workspaces (a paying Pro of the current catalog, not a contract) and hands the card its numbers.
 */
export const WorkspacesBillingCard = async ({
  organizationId,
  billing,
  workspaceCount,
  billingCatalog,
  isOwnerOrManager,
}: {
  readonly organizationId: string;
  /** The organization's billing, synced from Stripe. */
  readonly billing: TOrganizationBilling;
  readonly workspaceCount: number;
  readonly billingCatalog: TStripeBillingCatalogDisplay;
  readonly isOwnerOrManager: boolean;
}) => {
  // Worked out once per request (E22): the billing page reads the same map.
  const isContract = (await getFeatureAccessMap(organizationId)).contract === "on";
  const interval = billing.stripe?.interval === "yearly" ? "yearly" : "monthly";
  const workspacePrice = billingCatalog.pro[interval].workspacePrice;

  const model = getWorkspacesCardModel({
    workspacesInUse: workspaceCount,
    workspaceLimit: billing.limits.workspaces,
    extraWorkspaces: billing.stripe?.extraWorkspaces,
    canBuy: canBuyExtraWorkspaces({
      isFormbricksCloud: IS_FORMBRICKS_CLOUD,
      stripe: billing.stripe,
      isContract,
      hasPendingPlanChange: Boolean(billing.stripe?.pendingChange),
    }),
    hasPaymentMethod: billing.stripe?.hasPaymentMethod === true,
    isOwnerOrManager,
    workspacePrice,
  });

  return (
    <WorkspacesCard
      organizationId={organizationId}
      model={model}
      workspacePrice={workspacePrice}
      interval={interval}
    />
  );
};
