"use client";
import { useTranslation } from "react-i18next";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { UnifyConfigNavigation } from "../components/unify-config-navigation";
import { TopicCommentExplorer } from "../topics-subtopics/components/topic-comment-explorer";

export const CommentExplorerClient = ({
  workspaceId,
  datasetId,
}: Readonly<{ workspaceId: string; datasetId: string }>) => {
  const { t } = useTranslation();
  return (
    <PageContentWrapper>
      <PageHeader pageTitle={t("workspace.unify.feedback_data")}>
        <UnifyConfigNavigation workspaceId={workspaceId} activeId="comment-explorer" />
      </PageHeader>
      <TopicCommentExplorer scope={{ workspaceId, datasetId }} />
    </PageContentWrapper>
  );
};
