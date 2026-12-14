import { notFound } from "next/navigation";
import { getTranslate } from "@/lingodotdev/server";
import { AnalysisPageLayout } from "@/modules/ee/analysis/components/analysis-page-layout";
import { getDashboardsPageAuth } from "@/modules/ee/analysis/lib/dashboards-page-auth";
import { getFeedbackDataAvailability } from "@/modules/ee/analysis/lib/feedback-data-availability";
import { getIsDashboardsEnabled } from "@/modules/ee/license-check/lib/utils";
import { FeedbackDataEmptyState } from "@/modules/ee/unify-feedback/components/feedback-data-empty-state";
import { CreateDashboardButton } from "../components/create-dashboard-button";
import { DashboardsTable } from "../components/dashboards-table";

interface DashboardsListPageProps {
  workspaceId: string;
}

export const DashboardsListPage = async ({ workspaceId }: Readonly<DashboardsListPageProps>) => {
  const t = await getTranslate();
  const { isReadOnly, organizationId, isOwnerOrManager, isDashboardViewer, userId } =
    await getDashboardsPageAuth(workspaceId);

  // Dashboards is never for sale online, so not On is Hidden: not found, with no upgrade prompt
  // (ADR 0105, ENG-7846). The (analysis) layout answers the same; pages render in parallel with it.
  if (!(await getIsDashboardsEnabled(organizationId))) notFound();

  // A Dashboard viewer sees the workspace's dashboards and nothing about its Feedback Datasets, which
  // they may not read (ADR-0025): no data-source empty states, no Create, no Charts tab.
  if (isDashboardViewer) {
    return (
      <AnalysisPageLayout
        pageTitle={t("common.dashboards")}
        workspaceId={workspaceId}
        hideSecondaryNavigation>
        <DashboardsTable workspaceId={workspaceId} isReadOnly />
      </AnalysisPageLayout>
    );
  }

  const feedbackDataAvailability = await getFeedbackDataAvailability(userId, workspaceId);

  if (feedbackDataAvailability.status === "no-directory") {
    return (
      <AnalysisPageLayout
        pageTitle={t("common.analysis")}
        workspaceId={workspaceId}
        cta={isReadOnly ? undefined : <CreateDashboardButton workspaceId={workspaceId} disabled={true} />}>
        <FeedbackDataEmptyState
          variant="no-directory"
          organizationId={organizationId}
          isOwnerOrManager={isOwnerOrManager}
        />
      </AnalysisPageLayout>
    );
  }

  const { feedbackSources, hasFeedbackRecords } = feedbackDataAvailability;

  return (
    <AnalysisPageLayout
      pageTitle={t("common.analysis")}
      workspaceId={workspaceId}
      cta={
        isReadOnly ? undefined : (
          <CreateDashboardButton workspaceId={workspaceId} disabled={!hasFeedbackRecords} />
        )
      }>
      {hasFeedbackRecords ? (
        <DashboardsTable workspaceId={workspaceId} isReadOnly={isReadOnly} />
      ) : (
        <FeedbackDataEmptyState
          variant="no-records"
          workspaceId={workspaceId}
          hasFeedbackSources={feedbackSources.length > 0}
        />
      )}
    </AnalysisPageLayout>
  );
};
