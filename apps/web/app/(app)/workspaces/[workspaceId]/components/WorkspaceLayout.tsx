import type { cookies } from "next/headers";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { MainNavigation } from "@/app/(app)/workspaces/[workspaceId]/components/MainNavigation";
import { TopControlBar } from "@/app/(app)/workspaces/[workspaceId]/components/TopControlBar";
import { IS_DEVELOPMENT, IS_FORMBRICKS_CLOUD, IS_FORMBRICKS_SURVEYS_CONFIGURED } from "@/lib/constants";
import { getAccessFlags } from "@/lib/membership/utils";
import { getTrialDaysRemaining } from "@/lib/trial-countdown";
import { getTranslate } from "@/lingodotdev/server";
import { ApiQueryClientProvider } from "@/modules/api/components/api-query-client-provider";
import { TrialEndingWarningModal } from "@/modules/ee/billing/components/trial-ending-warning-modal";
import { TrialResponseWarningModal } from "@/modules/ee/billing/components/trial-response-warning-modal";
import {
  getResponseWarning,
  getResponseWarningCookieName,
  hasFreeResponseWarnings,
} from "@/modules/ee/billing/lib/cloud-plan";
import { CreativesAccessProvider } from "@/modules/ee/creatives/components/creatives-access-provider";
import { getCreativesAccess } from "@/modules/ee/creatives/lib/access";
import { isCreativesVisible } from "@/modules/ee/creatives/lib/access-rules";
import { getPendingDowngradeSchedule } from "@/modules/ee/license-check/lib/license";
import { getOrganizationWorkspacesLimit } from "@/modules/ee/license-check/lib/utils";
import { getFeatureAccessMap } from "@/modules/entitlements/lib/feature-access";
import { LimitsReachedBanner } from "@/modules/ui/components/limits-reached-banner";
import { PendingDowngradeBanner } from "@/modules/ui/components/pending-downgrade-banner";
import { FeatureUpsellProvider } from "@/modules/upsell/components/feature-upsell-context";
import { getWorkspaceLimitOffer } from "@/modules/workspaces/lib/workspace-limit-action";
import { TWorkspaceLayoutData } from "@/modules/workspaces/types/workspace-auth";

type TCookieStore = Awaited<ReturnType<typeof cookies>>;

interface WorkspaceLayoutProps {
  readonly layoutData: TWorkspaceLayoutData;
  // Resolved by the parent layout before the `page` authorization surface opens. Reading `cookies()`
  // here would race a mid-render request close (ENG-3375).
  readonly cookieStore: TCookieStore;
  readonly children?: React.ReactNode;
}

// Show the loss-aversion trial-ending modal once on each of the last 3 days of the trial.
const getTrialEndingDaysRemaining = (trialEnd: string | Date, cookieStore: TCookieStore): number | null => {
  const daysRemaining = getTrialDaysRemaining(trialEnd);
  if (
    daysRemaining !== null &&
    daysRemaining >= 1 &&
    daysRemaining <= 3 &&
    !cookieStore.get(`trial_ending_shown_${daysRemaining}`)
  ) {
    return daysRemaining;
  }
  return null;
};

export const WorkspaceLayout = async ({ layoutData, cookieStore, children }: WorkspaceLayoutProps) => {
  const t = await getTranslate();

  // Destructure all data from props (NO database queries)
  const {
    user,
    organization,
    membership,
    workspace, // Current workspace details
    isAccessControlAllowed,
    workspacePermission,
    license,
    responseCount,
  } = layoutData;

  // Calculate derived values (no queries)
  const { isMember, isOwner, isManager } = getAccessFlags(membership.role);

  const { features, lastChecked, isPendingDowngrade, active, status } = license;
  const isMultiOrgEnabled = features?.isMultiOrgEnabled ?? false;
  const isTrialing = IS_FORMBRICKS_CLOUD && organization.billing?.stripe?.subscriptionStatus === "trialing";
  // Free (and legacy Hobby) only: excludes trials, paid and custom plans.
  const hasResponseWarnings = IS_FORMBRICKS_CLOUD && hasFreeResponseWarnings(organization.billing?.stripe);

  const [organizationWorkspacesLimit, creativesAccess, featureAccess] = await Promise.all([
    getOrganizationWorkspacesLimit(organization.id),
    getCreativesAccess({ organizationId: organization.id, workspaceId: workspace.id }),
    getFeatureAccessMap(organization.id),
  ]);
  const isOwnerOrManager = isOwner || isManager;
  const workspaceLimitOffer = getWorkspaceLimitOffer({
    organizationId: organization.id,
    isFormbricksCloud: IS_FORMBRICKS_CLOUD,
    isContract: featureAccess.contract === "on",
    stripe: organization.billing?.stripe,
    license,
  });

  // Validate that workspace permission exists for members
  if (isMember && !workspacePermission) {
    throw new ResourceNotFoundError(t("common.workspace"), null);
  }

  // (Free response warning and trial-ending target mutually exclusive audiences, so no stacking.)
  // The warnings follow the plan's included responses; collection never stops at the limit.
  const responseWarning = hasResponseWarnings
    ? getResponseWarning(
        responseCount,
        organization.billing.limits.monthly.responses,
        (threshold) => !!cookieStore.get(getResponseWarningCookieName(threshold))
      )
    : null;

  const trialEnd = organization.billing?.stripe?.trialEnd;
  const trialEndingDaysRemaining =
    isTrialing && trialEnd ? getTrialEndingDaysRemaining(trialEnd, cookieStore) : null;

  // Countdown for the sidebar's trial banner. `isTrialing` already carries the same cloud +
  // "trialing" subscription guard the sidebar used to apply itself.
  const trialDaysRemaining = isTrialing && trialEnd ? getTrialDaysRemaining(trialEnd) : null;

  const billingHref = `/workspaces/${workspace.id}/settings/organization/billing`;

  return (
    <CreativesAccessProvider access={creativesAccess}>
      <div className="flex h-screen min-h-screen flex-col overflow-hidden">
        {/* Hide the limits-reached toast on Free: the response-warning modal replaces it with richer copy + CTAs. */}
        {IS_FORMBRICKS_CLOUD && !isTrialing && !hasResponseWarnings && (
          <LimitsReachedBanner organization={organization} responseCount={responseCount} />
        )}

        <PendingDowngradeBanner
          organizationId={organization.id}
          {...getPendingDowngradeSchedule(lastChecked)}
          isPendingDowngrade={isPendingDowngrade ?? false}
          active={active}
          locale={user.locale}
          status={status}
        />

        {responseWarning && (
          <TrialResponseWarningModal
            // Each threshold is its own warning: a new one remounts the modal so it opens again.
            key={responseWarning.threshold}
            warning={responseWarning}
            billingHref={billingHref}
            responseCount={responseCount}
          />
        )}

        {trialEndingDaysRemaining && (
          <TrialEndingWarningModal
            // Each day is its own warning: a new day remounts the modal so it opens again.
            key={trialEndingDaysRemaining}
            daysRemaining={trialEndingDaysRemaining}
            billingHref={billingHref}
            endsOnHobby={organization.billing?.stripe?.trialEndsOnHobby === true}
            includedResponses={organization.billing.limits.monthly.responses}
          />
        )}

        {/* The sidebar and the breadcrumbs read the switcher lists through the dashboard API, and share one
            cache so opening one switcher after another costs a single request. */}
        <ApiQueryClientProvider>
          <div className="flex h-full">
            <MainNavigation
              organization={organization}
              user={user}
              workspace={{ id: workspace.id, name: workspace.name }}
              isFormbricksCloud={IS_FORMBRICKS_CLOUD}
              isDevelopment={IS_DEVELOPMENT}
              membershipRole={membership.role}
              organizationWorkspacesLimit={organizationWorkspacesLimit}
              workspaceLimitOffer={workspaceLimitOffer}
              isNoLicense={status === "no-license"}
              isAccessControlAllowed={isAccessControlAllowed}
              responseCount={responseCount}
              isFormbricksSurveysConfigured={IS_FORMBRICKS_SURVEYS_CONFIGURED}
              trialDaysRemaining={trialDaysRemaining}
              isCreativesVisible={isCreativesVisible(creativesAccess)}
              featureAccess={featureAccess}
            />
            <div id="mainContent" className="flex flex-1 flex-col overflow-hidden bg-slate-50">
              <TopControlBar
                currentOrganizationId={organization.id}
                isMultiOrgEnabled={isMultiOrgEnabled}
                organizationWorkspacesLimit={organizationWorkspacesLimit}
                workspaceLimitOffer={workspaceLimitOffer}
                isFormbricksCloud={IS_FORMBRICKS_CLOUD}
                isNoLicense={status === "no-license"}
                isOwnerOrManager={isOwnerOrManager}
                isAccessControlAllowed={isAccessControlAllowed}
                membershipRole={membership.role}
              />
              <div className="flex-1 overflow-y-auto">
                {/* The upsells on workspace pages (the AI unavailable alert among them) read it. */}
                <FeatureUpsellProvider
                  value={{
                    featureAccess,
                    organizationId: organization.id,
                    isFormbricksCloud: IS_FORMBRICKS_CLOUD,
                    isOwnerOrManager,
                  }}>
                  {children}
                </FeatureUpsellProvider>
              </div>
            </div>
          </div>
        </ApiQueryClientProvider>
      </div>
    </CreativesAccessProvider>
  );
};
