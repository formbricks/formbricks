import { useMemo } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { type TTopicPick, isTopicPicked, pickTopic } from "../lib/topic-pick";
import type { useDashboardViewFilters } from "./use-dashboard-view-filters";

/** As long as the survey Summary's own toast for a click that filters it. */
const TOPIC_TOAST_MS = 5000;

/**
 * What clicking a Topic on a chart does for this person; `null` while the dashboard is being arranged. The
 * filter's chip can be off screen from there, so a toast says what the click did to the whole dashboard.
 */
export const useTopicPicker = (
  {
    personalFilters,
    pickedOpenFilters,
    handleViewChange,
  }: Pick<
    ReturnType<typeof useDashboardViewFilters>,
    "personalFilters" | "pickedOpenFilters" | "handleViewChange"
  >,
  fieldLabel: (field: string) => string,
  isEditing: boolean
) => {
  const { t } = useTranslation();
  return useMemo(() => {
    if (isEditing) return null;
    const view = { personal: personalFilters, open: pickedOpenFilters };
    return {
      isPicked: (pick: TTopicPick) => isTopicPicked(view, pick),
      onPick: (pick: TTopicPick) => {
        const { personal, openPicks, effect, field } = pickTopic(view, pick);
        if (!handleViewChange(personal, openPicks)) return;
        const messages = {
          added: t("workspace.analysis.dashboards.topic_filter_added", {
            field: fieldLabel(field),
            topic: pick.value ?? t("workspace.analysis.charts.topic_value_unclassified"),
          }),
          replaced: t("workspace.analysis.dashboards.topic_filter_updated"),
          removed: t("workspace.analysis.dashboards.topic_filter_removed"),
        };
        toast.success(messages[effect], { duration: TOPIC_TOAST_MS });
      },
    };
  }, [isEditing, personalFilters, pickedOpenFilters, handleViewChange, fieldLabel, t]);
};
