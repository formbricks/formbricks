"use client";

import { useTranslation } from "react-i18next";
import { getUnifySectionHref } from "@/modules/ee/unify-feedback/lib/unify-hrefs";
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

  const activeId = activeIdProp ?? "feedback-records";

  const navigation = [
    {
      id: "sources",
      label: t("workspace.unify.feedback_sources"),
      href: getUnifySectionHref(workspaceId, "sources"),
    },
    {
      id: "feedback-records",
      label: t("workspace.unify.feedback_records"),
      href: getUnifySectionHref(workspaceId, "feedback-records"),
    },
    {
      id: "comment-explorer",
      label: t("workspace.unify.topic_management.comment_explorer"),
      href: getUnifySectionHref(workspaceId, "comment-explorer"),
    },
    {
      id: "taxonomy",
      label: t("workspace.unify.topics_and_subtopics"),
      href: getUnifySectionHref(workspaceId, "taxonomy"),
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
