import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { can } from "@/lib/authorization";
import { withAuthorizationSurface } from "@/lib/authorization/context";
import { getReportingTimeZone } from "@/lib/date-ranges";
import { getTranslate } from "@/lingodotdev/server";
import { getIsDataRetentionEnabled } from "@/modules/ee/license-check/lib/utils";
import { getOrganizationAuth } from "@/modules/organization/lib/utils";
import { redirectBillingRoleFromRestrictedOrgSettings } from "@/modules/settings/lib/redirect-billing-role";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { DataRetentionSecondaryNavigation } from "./components/data-retention-secondary-navigation";
import { RetentionHealthAlerts } from "./components/health/retention-health-alerts";
import { DataRetentionQueryClientProvider } from "./components/query-client-provider";

/**
 * The Data retention settings page around its tabs. For an organization without the feature the page is
 * not found: it is never for sale online, and the tabs' API routes would only answer 403 (ENG-3695).
 */
export const DataRetentionLayout = async ({
  params,
  children,
}: Readonly<{ params: Promise<{ organizationId: string }>; children: ReactNode }>) => {
  const { organizationId } = await params;
  const t = await getTranslate();

  await redirectBillingRoleFromRestrictedOrgSettings(organizationId);

  const { organization, session } = await getOrganizationAuth(organizationId);
  const [canManage, isDataRetentionEnabled] = await Promise.all([
    withAuthorizationSurface("page", () =>
      can({ type: "user", id: session.user.id }, "organization.manage", {
        type: "organization",
        id: organization.id,
      })
    ),
    getIsDataRetentionEnabled(organization.id),
  ]);

  const pageTitle = t("workspace.settings.data_retention.title");

  // Data retention is never for sale online: without it the page is not found (ADR 0072).
  if (!isDataRetentionEnabled) notFound();

  return (
    <DataRetentionQueryClientProvider>
      <PageContentWrapper>
        <PageHeader pageTitle={pageTitle}>
          <DataRetentionSecondaryNavigation organizationId={organization.id} canManage={canManage} />
        </PageHeader>
        {canManage ? (
          <RetentionHealthAlerts
            organizationId={organization.id}
            timeZone={getReportingTimeZone(organization.displayTimeZone)}
          />
        ) : null}
        {children}
      </PageContentWrapper>
    </DataRetentionQueryClientProvider>
  );
};
