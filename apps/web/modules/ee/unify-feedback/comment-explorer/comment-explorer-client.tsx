"use client";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Label } from "@/modules/ui/components/label";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { UnifyConfigNavigation } from "../components/unify-config-navigation";
import { TopicCommentExplorer } from "../topics-subtopics/components/topic-comment-explorer";

export const CommentExplorerClient = ({
  workspaceId,
  directories,
}: Readonly<{ workspaceId: string; directories: { id: string; name: string }[] }>) => {
  const { t } = useTranslation();
  const [datasetId, setDatasetId] = useState(directories[0]?.id ?? "");
  return (
    <PageContentWrapper>
      <PageHeader pageTitle={t("workspace.unify.feedback_data")}>
        <UnifyConfigNavigation workspaceId={workspaceId} activeId="comment-explorer" />
      </PageHeader>
      <div className="space-y-4">
        <div className="max-w-xs space-y-1">
          <Label htmlFor="comment-dataset">{t("workspace.unify.feedback_directory")}</Label>
          <Select value={datasetId} onValueChange={setDatasetId}>
            <SelectTrigger id="comment-dataset">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {directories.map((directory) => (
                <SelectItem key={directory.id} value={directory.id}>
                  {directory.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <TopicCommentExplorer key={datasetId} scope={{ workspaceId, datasetId }} />
      </div>
    </PageContentWrapper>
  );
};
