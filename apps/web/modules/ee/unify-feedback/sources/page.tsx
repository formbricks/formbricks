import { notFound } from "next/navigation";
import { getFeedbackSourcesWithMappings } from "@/lib/feedback-source/service";
import { getSurveys } from "@/lib/survey/service";
import { getUserVisibleSurveyWhere } from "@/lib/survey/visibility/actor-context";
import { getTranslate } from "@/lingodotdev/server";
import { getIsFeedbackDirectoriesEnabled } from "@/modules/ee/license-check/lib/utils";
import { FeedbackDataEmptyState } from "@/modules/ee/unify-feedback/components/feedback-data-empty-state";
import { UnifyConfigNavigation } from "@/modules/ee/unify-feedback/components/unify-config-navigation";
import { getAuthorizedWorkspaceFeedbackDirectories } from "@/modules/ee/unify-feedback/lib/access";
import { isSurveyVisibilityEnforced } from "@/modules/survey/visibility/lib/gate";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { getWorkspaceAuth } from "@/modules/workspaces/lib/utils";
import { FeedbackSourcesSection } from "./components/feedback-sources-page-client";
import { transformToUnifySurvey } from "./lib";

// Renders the Feedback Sources tab of the Unify feedback branch.
export const UnifyFeedbackSourcesPage = async (
  props: Readonly<{ params: Promise<{ workspaceId: string }> }>
) => {
  const t = await getTranslate();
  const { workspaceId } = await props.params;

  const {
    isOwner,
    isManager,
    hasReadAccess,
    hasReadWriteAccess,
    hasManageAccess,
    isReadOnly,
    session,
    organization,
  } = await getWorkspaceAuth(workspaceId);

  if (!session) {
    throw new Error(t("common.session_not_found"));
  }

  const hasAccess = isOwner || isManager || hasReadAccess || hasReadWriteAccess || hasManageAccess;
  if (!hasAccess) {
    return notFound();
  }

  // Feedback Data is never for sale online, so not On is Hidden: not found, with no upgrade prompt
  // (ADR 0072, ENG-7846). The unify layout answers the same; pages render in parallel with it.
  if (!(await getIsFeedbackDirectoriesEnabled(organization.id))) notFound();

  const [feedbackSources, surveys, directories, surveyVisibilityEnabled] = await Promise.all([
    getFeedbackSourcesWithMappings(workspaceId),
    getUserVisibleSurveyWhere(session.user.id, organization.id).then((where) =>
      getSurveys(workspaceId, where)
    ),
    getAuthorizedWorkspaceFeedbackDirectories(session.user.id, workspaceId),
    isSurveyVisibilityEnforced(),
  ]);

  if (directories.length === 0) {
    return (
      <PageContentWrapper>
        <PageHeader pageTitle={t("workspace.unify.feedback_data")}>
          <UnifyConfigNavigation workspaceId={workspaceId} activeId="sources" />
        </PageHeader>
        <FeedbackDataEmptyState
          variant="no-directory"
          organizationId={organization.id}
          isOwnerOrManager={isOwner || isManager}
        />
      </PageContentWrapper>
    );
  }

  const unifySurveys = surveys.map(transformToUnifySurvey);

  return (
    <FeedbackSourcesSection
      workspaceId={workspaceId}
      initialFeedbackSources={feedbackSources}
      initialSurveys={unifySurveys}
      directories={directories}
      isReadOnly={isReadOnly}
      surveyVisibilityEnabled={surveyVisibilityEnabled}
    />
  );
};
