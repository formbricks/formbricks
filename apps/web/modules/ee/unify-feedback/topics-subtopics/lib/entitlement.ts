import "server-only";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { CLOUD_STRIPE_FEATURE_LOOKUP_KEYS } from "@/modules/billing/lib/stripe-catalog";
import { getIsFeedbackDirectoriesEnabled } from "@/modules/ee/license-check/lib/utils";
import { hasOrganizationEntitlementWithLicenseGuard } from "@/modules/entitlements/lib/checks";

/** Cloud's Scale add-on is a distinct Stripe entitlement; self-hosted uses its Datasets license. */
export const getIsTopicLabelingEnabled = async (organizationId: string): Promise<boolean> => {
  if (!(await getIsFeedbackDirectoriesEnabled(organizationId))) return false;
  return (
    !IS_FORMBRICKS_CLOUD ||
    hasOrganizationEntitlementWithLicenseGuard(
      organizationId,
      CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.TOPIC_LABELING
    )
  );
};
