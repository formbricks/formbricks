"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import { getUnifySectionHref } from "@/modules/ee/unify-feedback/lib/unify-hrefs";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { useOptionalFeatureAccess } from "@/modules/upsell/components/feature-upsell-context";

interface TopicsAvailabilityAlertProps {
  /** The dataset loaded and has no topics: says where to generate them instead of leaving the fields missing. */
  isEmpty: boolean;
  /** The dataset's topics could not be loaded (Hub unreachable): says so, rather than that there are none. */
  isUnavailable: boolean;
  workspaceId?: string;
}

/** Why a dataset has no topics to group by, under the field that would list them. */
export const TopicsAvailabilityAlert = ({
  isEmpty,
  isUnavailable,
  workspaceId,
}: Readonly<TopicsAvailabilityAlertProps>) => {
  const { t } = useTranslation();
  // The Topics & Subtopics page exists only for an organization with topic labeling; others would be sent to a 404.
  const canGenerateTopics = useOptionalFeatureAccess("topic-labeling") === "on";

  return (
    <>
      {isUnavailable && (
        <Alert variant="warning" alertRole="status">
          <AlertDescription>{t("workspace.unify.taxonomy_assignment_unavailable")}</AlertDescription>
        </Alert>
      )}
      {canGenerateTopics && isEmpty && (
        <Alert variant="info" alertRole="status">
          <AlertDescription>
            {t("workspace.analysis.charts.topics_empty_state")}{" "}
            {workspaceId && (
              <Link className="font-medium underline" href={getUnifySectionHref(workspaceId, "taxonomy")}>
                {t("workspace.analysis.charts.topics_empty_state_link")}
              </Link>
            )}
          </AlertDescription>
        </Alert>
      )}
    </>
  );
};
