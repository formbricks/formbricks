import { notFound } from "next/navigation";
import { getAISmartToolsUnavailableReason, getOrganizationAIConfig } from "@/lib/ai/service";
import { getTranslate } from "@/lingodotdev/server";
import { ChartsList } from "@/modules/ee/analysis/charts/components/charts-list";
import { CreateChartButton } from "@/modules/ee/analysis/charts/components/create-chart-button";
import { AnalysisPageLayout } from "@/modules/ee/analysis/components/analysis-page-layout";
import { getFeedbackDataAvailability } from "@/modules/ee/analysis/lib/feedback-data-availability";
import { getIsDashboardsEnabled } from "@/modules/ee/license-check/lib/utils";
import { FeedbackDataEmptyState } from "@/modules/ee/unify-feedback/components/feedback-data-empty-state";
import { getWorkspaceAuth } from "@/modules/workspaces/lib/utils";

interface ChartsListPageProps {
  workspaceId: string;
}

export async function ChartsListPage({ workspaceId }: Readonly<ChartsListPageProps>) {
  const t = await getTranslate();
  const { isReadOnly, organization, isOwner, isManager, session } = await getWorkspaceAuth(workspaceId);

  // Charts belong to Dashboards, which is never for sale online: not On is Hidden, so not found with
  // no upgrade prompt (ADR 0102, ENG-7846). The (analysis) layout answers the same.
  if (!(await getIsDashboardsEnabled(organization.id))) notFound();

  const [feedbackDataAvailability, aiConfig] = await Promise.all([
    getFeedbackDataAvailability(session.user.id, workspaceId),
    getOrganizationAIConfig(organization.id),
  ]);
  const aiUnavailableReason = getAISmartToolsUnavailableReason(aiConfig);
  const isAIAvailable = !aiUnavailableReason;

  if (feedbackDataAvailability.status === "no-directory") {
    return (
      <AnalysisPageLayout
        pageTitle={t("common.analysis")}
        workspaceId={workspaceId}
        cta={
          isReadOnly ? undefined : (
            <CreateChartButton
              workspaceId={workspaceId}
              directories={[]}
              buttonProps={{ disabled: true }}
              isAIAvailable={isAIAvailable}
              aiUnavailableReason={aiUnavailableReason}
            />
          )
        }>
        <FeedbackDataEmptyState
          variant="no-directory"
          organizationId={organization.id}
          isOwnerOrManager={isOwner || isManager}
        />
      </AnalysisPageLayout>
    );
  }

  const { directories, feedbackSources, hasFeedbackRecords } = feedbackDataAvailability;

  return (
    <AnalysisPageLayout
      pageTitle={t("common.analysis")}
      workspaceId={workspaceId}
      cta={
        isReadOnly ? undefined : (
          <CreateChartButton
            workspaceId={workspaceId}
            directories={directories}
            buttonProps={{ disabled: !hasFeedbackRecords }}
            isAIAvailable={isAIAvailable}
            aiUnavailableReason={aiUnavailableReason}
          />
        )
      }>
      {hasFeedbackRecords ? (
        <ChartsList
          workspaceId={workspaceId}
          isReadOnly={isReadOnly}
          directories={directories}
          isAIAvailable={isAIAvailable}
          aiUnavailableReason={aiUnavailableReason}
        />
      ) : (
        <FeedbackDataEmptyState
          variant="no-records"
          workspaceId={workspaceId}
          hasFeedbackSources={feedbackSources.length > 0}
        />
      )}
    </AnalysisPageLayout>
  );
}
