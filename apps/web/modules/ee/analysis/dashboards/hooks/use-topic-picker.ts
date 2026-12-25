import { useMemo } from "react";
import { type TTopicPick, isTopicPicked, pickTopic } from "../lib/topic-pick";
import type { useDashboardViewFilters } from "./use-dashboard-view-filters";

/** What clicking a Topic on a chart does for this person; `null` while the dashboard is being arranged. */
export const useTopicPicker = (
  {
    personalFilters,
    pickedOpenFilters,
    handleViewChange,
  }: Pick<
    ReturnType<typeof useDashboardViewFilters>,
    "personalFilters" | "pickedOpenFilters" | "handleViewChange"
  >,
  isEditing: boolean
) =>
  useMemo(() => {
    if (isEditing) return null;
    const view = { personal: personalFilters, open: pickedOpenFilters };
    return {
      isPicked: (pick: TTopicPick) => isTopicPicked(view, pick),
      onPick: (pick: TTopicPick) => {
        const { personal, openPicks } = pickTopic(view, pick);
        handleViewChange(personal, openPicks);
      },
    };
  }, [isEditing, personalFilters, pickedOpenFilters, handleViewChange]);
