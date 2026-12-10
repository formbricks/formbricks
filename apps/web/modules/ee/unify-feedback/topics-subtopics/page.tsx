import { notFound } from "next/navigation";
import { can } from "@/lib/authorization";
import { getTranslate } from "@/lingodotdev/server";
import { getIsFeedbackDirectoriesEnabled } from "@/modules/ee/license-check/lib/utils";
import { FeedbackDataEmptyState } from "@/modules/ee/unify-feedback/components/feedback-data-empty-state";
import { UnifyConfigNavigation } from "@/modules/ee/unify-feedback/components/unify-config-navigation";
import { getAuthorizedWorkspaceFeedbackDirectories } from "@/modules/ee/unify-feedback/lib/access";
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
  // (ADR 0102, ENG-7846). The unify layout answers the same; pages render in parallel with it.
  if (!(await getIsFeedbackDirectoriesEnabled(organization.id))) notFound();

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

  const directoryMap = Object.fromEntries(directories.map((directory) => [directory.id, directory.name]));
  // A directory's taxonomy is one tree shared by every workspace the directory is assigned to, and it
  // carries no workspace of its own — so changing it (generate, rename, remove) is an org-level act
  // and stays with owners and managers (ENG-1770). Everyone else gets the read-only view.
  const canWrite = await can({ type: "user", id: session.user.id }, "organization.manage", {
    type: "organization",
    id: organization.id,
  });

  return (
    <TopicsSubtopicsPage workspaceId={params.workspaceId} directoryMap={directoryMap} canWrite={canWrite} />
  );
};
