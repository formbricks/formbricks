import {
  RESPONSE_SUBTOPIC_DIMENSION_ID,
  RESPONSE_TOPIC_DIMENSION_ID,
  isResponseTopicDimensionId,
  isSubtopicDimensionId,
  isTopicDimensionId,
} from "@/modules/ee/analysis/lib/topic-field-definitions";
import type { TDashboardFilterState } from "./dashboard-filter-state";
import type { TPickedOpenFilter } from "./open-filter-picks";

/** A Topic or Subtopic clicked on a chart: the chart's field, and its value or `null` for "Unclassified". */
export type TTopicPick = { dimension: string; value: string | null };

type TTopicView = {
  personal: readonly TDashboardFilterState[];
  open: readonly TPickedOpenFilter[];
};

/** What a click changes: the person's own filters, and their picks in the Open ones by filter id. */
export type TTopicViewChange = { personal: TDashboardFilterState[]; openPicks: Record<string, string[]> };

/**
 * The person's own filter a click stands for. Always the response's Topic, whichever Topic field the chart
 * is grouped by: a score sits on another answer than the comment, so only this lets the score tiles follow.
 */
const toPersonalFilter = ({ dimension, value }: TTopicPick): TDashboardFilterState => {
  const field = isSubtopicDimensionId(dimension)
    ? RESPONSE_SUBTOPIC_DIMENSION_ID
    : RESPONSE_TOPIC_DIMENSION_ID;
  return value === null
    ? { field, operator: "notSet", values: [] }
    : { field, operator: "equals", values: [value] };
};

/** A filter a click replaces. One that leaves a Topic out, or asks for any Topic at all, is no pick of one. */
const isTopicPickFilter = ({ field, operator }: Pick<TDashboardFilterState, "field" | "operator">) =>
  isTopicDimensionId(field) && (operator === "equals" || operator === "notSet");

/**
 * The pinned Topic filter a click picks in, if an editor pinned one on the same level. "Unclassified" is no
 * value of one, so it is always the person's own filter.
 */
const findPinned = (open: readonly TPickedOpenFilter[], pick: TTopicPick): TPickedOpenFilter | undefined => {
  if (pick.value === null) return undefined;
  const sameLevel = open.filter(
    ({ filter }) =>
      isTopicPickFilter(filter) &&
      isSubtopicDimensionId(filter.field) === isSubtopicDimensionId(pick.dimension)
  );
  return sameLevel.find(({ filter }) => isResponseTopicDimensionId(filter.field)) ?? sameLevel[0];
};

const holdsOnly = (values: readonly string[], value: string | null): boolean =>
  value === null ? values.length === 0 : values.length === 1 && values[0] === value;

/** Whether the dashboard is filtered by this Topic, so clicking it again clears it. */
export const isTopicPicked = ({ personal, open }: TTopicView, pick: TTopicPick): boolean => {
  const pinned = findPinned(open, pick);
  if (pinned) return holdsOnly(pinned.values, pick.value);
  const own = toPersonalFilter(pick);
  return personal.some(
    ({ field, operator, values }) =>
      field === own.field && operator === own.operator && holdsOnly(values, pick.value)
  );
};

/**
 * A click on a Topic (ENG-8569): the dashboard narrows to it, in place of any Topic or Subtopic picked
 * before, and a click on the picked one clears it. With a Topic filter pinned for everyone, the click picks
 * in that one instead of adding a second.
 */
export const pickTopic = ({ personal, open }: TTopicView, pick: TTopicPick): TTopicViewChange => {
  const isCleared = isTopicPicked({ personal, open }, pick);
  const pinned = findPinned(open, pick);
  const openPicks = Object.fromEntries(
    open
      .filter(({ filter, values }) => isTopicPickFilter(filter) && values.length > 0)
      .map(({ filter }) => [filter.id, [] as string[]])
  );
  const kept = personal.filter((filter) => !isTopicPickFilter(filter));
  if (isCleared) return { personal: kept, openPicks };
  if (pinned && pick.value !== null) {
    return { personal: kept, openPicks: { ...openPicks, [pinned.filter.id]: [pick.value] } };
  }
  return { personal: [...kept, toPersonalFilter(pick)], openPicks };
};
