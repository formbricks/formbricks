import { notFound } from "next/navigation";
import { can } from "@/lib/authorization";
import { getTranslate } from "@/lingodotdev/server";
import { getDatasetKnowledgeGraph } from "@/modules/ee/knowledge-graphs/lib/workspace-assignments";
import { FeedbackDataEmptyState } from "@/modules/ee/unify-feedback/components/feedback-data-empty-state";
import { UnifyConfigNavigation } from "@/modules/ee/unify-feedback/components/unify-config-navigation";
import { getAuthorizedWorkspaceFeedbackDirectories } from "@/modules/ee/unify-feedback/lib/access";
import { getIsTopicLabelingEnabled } from "@/modules/ee/unify-feedback/topics-subtopics/lib/entitlement";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { getWorkspaceAuth } from "@/modules/workspaces/lib/utils";
import { TopicsSubtopicsPage } from "./pages/topics-subtopics-page";

export const UnifyTopicsSubtopicsPage = async (
  props: Readonly<{ params: Promise<{ workspaceId: string }> }>
) => {
  const t = await getTranslate();
  const params = await props.params;

  const { isOwner, isManager, hasReadAccess, hasReadWriteAccess, hasManageAccess, session, organization } =
    await getWorkspaceAuth(params.workspaceId);

  if (!session) {
    throw new Error(t("common.session_not_found"));
  }

  const hasAccess = isOwner || isManager || hasReadAccess || hasReadWriteAccess || hasManageAccess;
  if (!hasAccess) {
    return notFound();
  }

  // Feedback Data is never for sale online, so not On is Hidden: not found, with no upgrade prompt
  // (ADR 0105, ENG-7846). The unify layout answers the same; pages render in parallel with it.
  if (!(await getIsTopicLabelingEnabled(organization.id))) notFound();

  const directories = await getAuthorizedWorkspaceFeedbackDirectories(session.user.id, params.workspaceId);

  if (directories.length === 0) {
    return (
      <PageContentWrapper>
        <PageHeader pageTitle={t("workspace.unify.feedback_data")}>
          <UnifyConfigNavigation workspaceId={params.workspaceId} activeId="taxonomy" />
        </PageHeader>
        <FeedbackDataEmptyState
          variant="no-directory"
          organizationId={organization.id}
          isOwnerOrManager={isOwner || isManager}
        />
      </PageContentWrapper>
    );
  }

  // A workspace has one Feedback Dataset; pages inside the workspace read it, never pick one.
  const datasetId = directories[0].id;
  // Workspace managers curate the shared tree. Start over has a separate organization-admin guard.
  const canWrite = await can({ type: "user", id: session.user.id }, "workspace.manage", {
    type: "workspace",
    id: params.workspaceId,
  });
  // Datasets are managed under organization.manage, the same check the Feedback Datasets page uses.
  const canManageDatasets = await can({ type: "user", id: session.user.id }, "organization.manage", {
    type: "organization",
    id: organization.id,
  });
  const canStartOver = canWrite && canManageDatasets;
  const knowledgeGraph = await getDatasetKnowledgeGraph(datasetId);

  return (
    <TopicsSubtopicsPage
      workspaceId={params.workspaceId}
      datasetId={datasetId}
      datasetName={directories[0].name}
      organizationId={organization.id}
      canManageDatasets={canManageDatasets}
      knowledgeGraph={knowledgeGraph}
      canCompute={organization.isAISmartToolsEnabled}
      canWrite={canWrite}
      canStartOver={canStartOver}
    />
  );
};
