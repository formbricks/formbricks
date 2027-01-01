import { pickValuesOf } from "@/modules/ee/analysis/dashboards/lib/dashboard-filter-picks";
import type {
  TDashboardFilter,
  TDashboardFilterPicks,
} from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";
import {
  TOPIC_PATH_SEPARATOR,
  isSubtopicDimensionId,
  isTopicDimensionId,
} from "@/modules/ee/analysis/lib/topic-field-definitions";

/**
 * A person's own Topic filters on a Key drivers chart (ADR-0026): it leaves them out, because once every
 * response mentions the Topic there is nothing left to compare, and highlights the picked Topic instead. A
 * filter an editor locked is no such filter: it is not among the request's, and still applies. One with
 * nothing picked narrows no chart, so it is not among those left out.
 */
export const splitTopicFilters = (
  filters: readonly TDashboardFilter[],
  picks: TDashboardFilterPicks
): { applied: TDashboardFilter[]; ignored: TDashboardFilter[] } => ({
  applied: filters.filter(({ field }) => !isTopicDimensionId(field)),
  ignored: filters.filter(
    (filter) => isTopicDimensionId(filter.field) && pickValuesOf(filter, picks[filter.id]) !== null
  ),
});

/** Whether a picked topic or subtopic is the one a bar stands for, or holds it, or is held by it. */
const matches = (row: string, pick: string, isSubtopicRow: boolean, isSubtopicPick: boolean): boolean => {
  if (isSubtopicRow === isSubtopicPick) return row === pick;
  const [topic, subtopic] = isSubtopicRow ? [pick, row] : [row, pick];
  return subtopic.startsWith(`${topic}${TOPIC_PATH_SEPARATOR}`);
};

/** The bars to highlight: those of the Topics and Subtopics a person picked in the filters left out. */
export const findPickedTopics = (
  topics: readonly string[],
  dimension: string,
  ignored: readonly TDashboardFilter[],
  picks: TDashboardFilterPicks
): string[] => {
  const isSubtopicRow = isSubtopicDimensionId(dimension);
  const chosen = ignored
    .filter(({ operator }) => operator === "equals")
    .flatMap(({ id, field }) =>
      (picks[id] ?? []).map((value) => ({ value, isSubtopic: isSubtopicDimensionId(field) }))
    );
  return topics.filter((topic) =>
    chosen.some(({ value, isSubtopic }) => matches(topic, value, isSubtopicRow, isSubtopic))
  );
};
