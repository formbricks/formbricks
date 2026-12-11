import type { ReactNode } from "react";
import { getReportingTimeZone } from "@/lib/date-ranges";
import { getOrganization } from "@/lib/organization/service";
import { getTranslate } from "@/lingodotdev/server";
import { WorkflowsUpgradePrompt } from "@/modules/ee/workflows/components/workflows-upgrade-prompt";
import { WorkspaceWorkflowsHeaderCta } from "@/modules/ee/workflows/components/workspace-workflows-header-cta";
import { WorkspaceWorkflowsSecondaryNavigation } from "@/modules/ee/workflows/components/workspace-workflows-secondary-navigation";
import { getWorkflowsRouteAuth } from "@/modules/ee/workflows/lib/auth";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { WorkflowsQueryClientProvider } from "./query-client-provider";

const WorkspaceWorkflowsLayout = async (
  props: Readonly<{ params: Promise<{ workspaceId: string }>; children: ReactNode }>
) => {
  const params = await props.params;
  const { isReadOnly, isWorkflowsEnabled, organizationId } = await getWorkflowsRouteAuth(params.workspaceId);
  const t = await getTranslate();

  if (!isWorkflowsEnabled) {
    // Not entitled: keep the page skeleton (title + tabs, both tabs land on this prompt) but render
    // the upsell instead of the feature. No CTA and no children — the client pages fetch through
    // the now-403 workflows API and must not mount.
    return (
      <PageContentWrapper>
        <PageHeader pageTitle={t("common.workflows")}>
          <WorkspaceWorkflowsSecondaryNavigation workspaceId={params.workspaceId} />
        </PageHeader>
        <WorkflowsUpgradePrompt organizationId={organizationId} />
      </PageContentWrapper>
    );
  }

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
