import type { ReactNode } from "react";
import { getReportingTimeZone } from "@/lib/date-ranges";
import { getOrganization } from "@/lib/organization/service";
import { getTranslate } from "@/lingodotdev/server";
import { WorkspaceWorkflowsHeaderCta } from "@/modules/ee/workflows/components/workspace-workflows-header-cta";
import { WorkspaceWorkflowsSecondaryNavigation } from "@/modules/ee/workflows/components/workspace-workflows-secondary-navigation";
import { getWorkflowsRouteAuth } from "@/modules/ee/workflows/lib/auth";
import { workspaceFeatureMetadata } from "@/modules/entitlements/lib/feature-metadata";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { WorkflowsQueryClientProvider } from "./query-client-provider";

export const generateMetadata = workspaceFeatureMetadata("workflows");

const WorkspaceWorkflowsLayout = async (
  props: Readonly<{ params: Promise<{ workspaceId: string }>; children: ReactNode }>
) => {
  const params = await props.params;
  // Not found when the organization does not have Workflows (ADR 0105).
  const { isReadOnly, organizationId } = await getWorkflowsRouteAuth(params.workspaceId);
  const t = await getTranslate();

  // A new Schedule trigger starts in the organization's display time zone (ADR 0085).
  const displayTimeZone = getReportingTimeZone((await getOrganization(organizationId))?.displayTimeZone);

  return (
    <WorkflowsQueryClientProvider>
      <PageContentWrapper>
        <PageHeader
          pageTitle={t("common.workflows")}
          cta={
            <WorkspaceWorkflowsHeaderCta
              workspaceId={params.workspaceId}
              isReadOnly={isReadOnly}
              displayTimeZone={displayTimeZone}
            />
          }>
          <WorkspaceWorkflowsSecondaryNavigation workspaceId={params.workspaceId} />
        </PageHeader>
        {props.children}
      </PageContentWrapper>
    </WorkflowsQueryClientProvider>
  );
};

export default WorkspaceWorkflowsLayout;
