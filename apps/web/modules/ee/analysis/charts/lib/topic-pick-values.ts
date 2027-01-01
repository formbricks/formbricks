import type { TTopicPick } from "@/modules/ee/analysis/dashboards/lib/topic-pick";
import { EMPTY_GROUP_VALUE } from "./chart-series";

/** The Topic behind a value as a chart keys it: its empty group is "Unclassified". */
export const toTopicPick = (dimension: string, value: unknown): TTopicPick => ({
  dimension,
  value: typeof value === "string" && value !== EMPTY_GROUP_VALUE ? value : null,
});

/** The value each series of a grouped chart stands for on one of its groupings. */
export const getSeriesValues = (
  seriesGroups: Record<string, string[]>,
  groupIndex: number
): Record<string, string> =>
  Object.fromEntries(Object.entries(seriesGroups).map(([key, groups]) => [key, groups[groupIndex]]));
