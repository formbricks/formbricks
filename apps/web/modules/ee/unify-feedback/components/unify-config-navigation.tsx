"use client";

import { useTranslation } from "react-i18next";
import { SecondaryNavigation } from "@/modules/ui/components/secondary-navigation";
import { useFeatureAccess } from "@/modules/upsell/components/feature-upsell-context";

interface UnifyConfigNavigationProps {
  readonly workspaceId: string;
  readonly activeId?: string;
  readonly loading?: boolean;
}

export const UnifyConfigNavigation = ({
  workspaceId,
  activeId: activeIdProp,
  loading,
}: UnifyConfigNavigationProps) => {
  const { t } = useTranslation();
  const topicAccess = useFeatureAccess("topic-labeling");
  const baseHref = `/workspaces/${workspaceId}/unify`;

  const activeId = activeIdProp ?? "feedback-records";

  const navigation = [
    {
      id: "sources",
      label: t("workspace.unify.feedback_sources"),
      href: `${baseHref}/sources`,
    },
    {
      id: "feedback-records",
      label: t("workspace.unify.feedback_records"),
      href: `${baseHref}/feedback-records`,
    },
    {
      id: "comment-explorer",
      label: t("workspace.unify.topic_management.comment_explorer"),
      href: `${baseHref}/comment-explorer`,
    },
    {
      id: "taxonomy",
      label: t("workspace.unify.topics_and_subtopics"),
      href: `${baseHref}/taxonomy`,
    },
  ].filter((item) => item.id !== "taxonomy" || topicAccess !== "hidden");

  return (
    <SecondaryNavigation
      navigation={navigation}
      activeId={activeId}
      loading={loading}
      variant="steps"
      ariaLabel={t("workspace.unify.unify_feedback")}
    />
  );
};
