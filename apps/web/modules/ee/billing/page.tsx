import { notFound } from "next/navigation";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { env } from "@/lib/env";
import {
  getMonthlyOrganizationResponseCount,
  getMonthlyOrganizationWorkflowRunCount,
} from "@/lib/organization/service";
import { getPostHogFeatureFlag } from "@/lib/posthog/get-feature-flag";
import { getOrganizationWorkspacesCount } from "@/lib/workspace/service";
import { getTranslate } from "@/lingodotdev/server";
import { getCloudBillingDisplayContext } from "@/modules/ee/billing/lib/cloud-billing-display";
import { getStripeBillingCatalogDisplay } from "@/modules/ee/billing/lib/stripe-billing-catalog";
import { getOrganizationAuth } from "@/modules/organization/lib/utils";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { PricingTable } from "./components/pricing-table";
import { WorkspacesBillingCard } from "./components/workspaces-billing-card";

export const PricingPage = async (props: { readonly params: Promise<{ organizationId: string }> }) => {
  const params = await props.params;
  const t = await getTranslate();

  const { organization, isMember, isOwner, isManager, session } = await getOrganizationAuth(
    params.organizationId
  );

  if (!IS_FORMBRICKS_CLOUD) {
    notFound();
  }

  const [cloudBillingDisplayContext, billingCatalog] = await Promise.all([
    getCloudBillingDisplayContext(organization.id),
    getStripeBillingCatalogDisplay(),
  ]);

  const organizationWithSyncedBilling = {
    ...organization,
    billing: cloudBillingDisplayContext.billing,
  };

  const [responseCount, workspaceCount, workflowRunCount, planComparisonFlag] = await Promise.all([
    getMonthlyOrganizationResponseCount(organization.id),
    getOrganizationWorkspacesCount(organization.id),
    getMonthlyOrganizationWorkflowRunCount(organization.id),
    getPostHogFeatureFlag(session.user.id, "a-b_billing_plan-comparison-table"),
  ]);

  const hasBillingRights = !isMember;

  return (
    <PageContentWrapper>
      <PageHeader pageTitle={t("common.billing")} />

      <PricingTable
        userId={session.user.id}
        organization={organizationWithSyncedBilling}
        responseCount={responseCount}
        workspaceCount={workspaceCount}
        workflowRunCount={workflowRunCount}
        isPlanComparison={planComparisonFlag === "test"}
        hasBillingRights={hasBillingRights}
        currentCloudPlan={cloudBillingDisplayContext.currentCloudPlan}
        currentLegacyPlan={cloudBillingDisplayContext.legacyPlan}
        currentBillingInterval={cloudBillingDisplayContext.currentBillingInterval}
        currentSubscriptionStatus={cloudBillingDisplayContext.currentSubscriptionStatus}
        pendingChange={cloudBillingDisplayContext.pendingChange}
        usageCycleStart={cloudBillingDisplayContext.usageCycleStart}
        usageCycleEnd={cloudBillingDisplayContext.usageCycleEnd}
        isStripeSetupIncomplete={!organizationWithSyncedBilling.billing.stripeCustomerId}
        trialDaysRemaining={cloudBillingDisplayContext.trialDaysRemaining}
        billingCatalog={billingCatalog}
        stripePublishableKey={env.STRIPE_PUBLISHABLE_KEY ?? null}
      />

      {/* ENG-7576: Billing › Workspaces. Self-contained; ENG-7853 places it in the redesigned page. */}
      <WorkspacesBillingCard
        organizationId={organization.id}
        billing={organizationWithSyncedBilling.billing}
        workspaceCount={workspaceCount}
        billingCatalog={billingCatalog}
        isOwnerOrManager={isOwner || isManager}
      />
    </PageContentWrapper>
  );
};
