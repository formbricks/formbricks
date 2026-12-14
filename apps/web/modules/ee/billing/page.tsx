import { notFound } from "next/navigation";
import { can } from "@/lib/authorization";
import { withAuthorizationSurface } from "@/lib/authorization/context";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { env } from "@/lib/env";
import {
  getMonthlyOrganizationResponseCount,
  getMonthlyOrganizationWorkflowRunCount,
} from "@/lib/organization/service";
import { getPostHogFeatureFlag } from "@/lib/posthog/get-feature-flag";
import { getOrganizationWorkspacesCount } from "@/lib/workspace/service";
import { getTranslate } from "@/lingodotdev/server";
import { getBillingPageView } from "@/modules/ee/billing/lib/billing-page-view";
import { getCloudBillingDisplayContext } from "@/modules/ee/billing/lib/cloud-billing-display";
import { CLOUD_PRO_PLAN_LIMITS } from "@/modules/ee/billing/lib/cloud-plan";
import { PRO_TRIAL_DAYS } from "@/modules/ee/billing/lib/organization-billing";
import { getProPlanShortfall } from "@/modules/ee/billing/lib/pro-plan-shortfall";
import { getStripeBillingCatalogDisplay } from "@/modules/ee/billing/lib/stripe-billing-catalog";
import { ExperienceSuiteBand } from "@/modules/entitlements/components/experience-suite-band";
import { ModuleList } from "@/modules/entitlements/components/module-list";
import { FEATURE_ACCESS_RULES, getFeatureAccessMap } from "@/modules/entitlements/lib/feature-access";
import { getOrganizationAuth } from "@/modules/organization/lib/utils";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { PricingTable } from "./components/pricing-table";
import { WorkspacesBillingCard } from "./components/workspaces-billing-card";

export const PricingPage = async (props: { readonly params: Promise<{ organizationId: string }> }) => {
  const params = await props.params;
  const t = await getTranslate();

  const { organization, session } = await getOrganizationAuth(params.organizationId);

  if (!IS_FORMBRICKS_CLOUD) {
    notFound();
  }

  const organizationResource = { type: "organization", id: organization.id } as const;
  const [cloudBillingDisplayContext, billingCatalog, featureAccess, canManage, canManageBilling] =
    await Promise.all([
      getCloudBillingDisplayContext(organization.id),
      getStripeBillingCatalogDisplay(),
      getFeatureAccessMap(organization.id),
      // Workspaces, the Experience Suite contact and feature requests are for owners and managers
      // (`organization.manage`).
      withAuthorizationSurface("page", () =>
        can({ type: "user", id: session.user.id }, "organization.manage", organizationResource)
      ),
      // The plan buttons and the customer portal (card details and invoices) are also for the billing role
      // (`organization.manage_billing`), as their endpoints are. Members read the page without them.
      withAuthorizationSurface("page", () =>
        can({ type: "user", id: session.user.id }, "organization.manage_billing", organizationResource)
      ),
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

  const view = getBillingPageView({
    plan: cloudBillingDisplayContext.currentCloudPlan,
    isContract: featureAccess.contract === "on",
    isTrialing: cloudBillingDisplayContext.currentSubscriptionStatus === "trialing",
  });
  const { limits } = organizationWithSyncedBilling.billing;
  const proPlanShortfall = view.legacySwitchWarning
    ? getProPlanShortfall({
        featureAccess,
        // What the current Pro carries is what Cloud sells online (E1).
        proFeatures: FEATURE_ACCESS_RULES.cloud_stripe.forSaleOnline,
        currentLimits: { workspaces: limits.workspaces, monthlyResponses: limits.monthly.responses },
        proLimits: CLOUD_PRO_PLAN_LIMITS,
      })
    : null;

  return (
    <PageContentWrapper>
      <PageHeader pageTitle={t("common.billing")} />

      <PricingTable
        userId={session.user.id}
        organization={organizationWithSyncedBilling}
        responseCount={responseCount}
        workflowRunCount={workflowRunCount}
        isPlanComparison={planComparisonFlag === "test"}
        canManageBilling={canManageBilling}
        view={view}
        proPlanShortfall={proPlanShortfall}
        proTrialDays={PRO_TRIAL_DAYS}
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
        planAddOns={
          // Billing › Workspaces (ENG-7576): the workspaces in use against the plan, and the extra workspaces on Pro.
          <WorkspacesBillingCard
            organizationId={organization.id}
            billing={organizationWithSyncedBilling.billing}
            workspaceCount={workspaceCount}
            billingCatalog={billingCatalog}
            isOwnerOrManager={canManage}
          />
        }
      />

      {(view.experienceSuiteBand || view.moduleList) && (
        <div className="mt-4 flex max-w-5xl flex-col gap-4">
          {view.experienceSuiteBand && <ExperienceSuiteBand showButton={canManage} />}
          {view.moduleList && (
            <ModuleList featureAccess={featureAccess} deployment="cloud" canRequestFeature={canManage} />
          )}
        </div>
      )}
    </PageContentWrapper>
  );
};
