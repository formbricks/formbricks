import type { Prisma } from "@formbricks/database/prisma";
import type { TOrganization, TOrganizationBilling } from "@formbricks/types/organizations";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { CLOUD_FREE_PLAN_LIMITS } from "@/modules/ee/billing/lib/cloud-plan";

/**
 * How an organization row is selected and shaped as `TOrganization`. Kept apart from the service so a loader
 * that reads the organization inside a wider query (the workspace layout's, ENG-7993) shapes it the same way.
 */
export const select = {
  id: true,
  createdAt: true,
  updatedAt: true,
  name: true,
  billing: {
    select: {
      stripeCustomerId: true,
      limits: true,
      usageCycleAnchor: true,
      stripe: true,
    },
  },
  isAISmartToolsEnabled: true,
  whitelabel: true,
  displayTimeZone: true,
} satisfies Prisma.OrganizationSelect;

export type TOrganizationWithBilling = Prisma.OrganizationGetPayload<{ select: typeof select }>;

export const getDefaultOrganizationBilling = (): TOrganizationBilling => ({
  limits: {
    workspaces: IS_FORMBRICKS_CLOUD ? CLOUD_FREE_PLAN_LIMITS.workspaces : 3,
    monthly: {
      responses: IS_FORMBRICKS_CLOUD ? CLOUD_FREE_PLAN_LIMITS.monthlyResponses : 1500,
      workflowRuns: null,
    },
  },
  stripeCustomerId: null,
  usageCycleAnchor: null,
});

export const mapOrganizationBilling = (
  billing: TOrganizationWithBilling["billing"]
): TOrganizationBilling => {
  const defaultBilling = getDefaultOrganizationBilling();

  if (!billing) {
    return defaultBilling;
  }

  return {
    stripeCustomerId: billing.stripeCustomerId,
    limits: billing.limits as TOrganizationBilling["limits"],
    usageCycleAnchor: billing.usageCycleAnchor,
    ...(billing.stripe == null ? {} : { stripe: billing.stripe as TOrganizationBilling["stripe"] }),
  };
};

export const mapOrganization = (organization: TOrganizationWithBilling): TOrganization => ({
  id: organization.id,
  createdAt: organization.createdAt,
  updatedAt: organization.updatedAt,
  name: organization.name,
  billing: mapOrganizationBilling(organization.billing),
  isAISmartToolsEnabled: organization.isAISmartToolsEnabled,
  whitelabel: organization.whitelabel as TOrganization["whitelabel"],
  displayTimeZone: organization.displayTimeZone,
});
