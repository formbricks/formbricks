import type { TDatasetTopicsState } from "./field-catalog";
import { isSubtopicDimensionId, isTopicDimensionId } from "./topic-field-definitions";

/** Most labels a refused topic value lists; the values lookup lists them all. */
const LISTED_TOPIC_LABELS = 20;

/**
 * The first value of a condition on a topic field that is not a current label of the dataset's taxonomy,
 * with the reason the validator gives for it (ENG-6989); `null` when every value is current. Only checked
 * where the labels were loaded, and only for the operators that compare whole labels: a `contains` value
 * is a fragment.
 */
export const findUnknownTopicValue = (
  member: string,
  operator: string,
  values: readonly string[],
  topics: TDatasetTopicsState | undefined
): { index: number; reason: string } | null => {
  if (!isTopicDimensionId(member) || topics?.status !== "active") return null;
  if (operator !== "equals" && operator !== "notEquals") return null;

  const subtopic = isSubtopicDimensionId(member);
  const labels = subtopic ? topics.labels.subtopics : topics.labels.topics;
  const known = new Set(labels);
  const index = values.findIndex((value) => !known.has(value));
  if (index === -1) return null;

  const kind = subtopic ? "subtopic" : "topic";
  const listed = labels.slice(0, LISTED_TOPIC_LABELS).join(", ");
  const more =
    labels.length > LISTED_TOPIC_LABELS
      ? `, and ${labels.length - LISTED_TOPIC_LABELS} more (GET /api/v3/charts/fields/${member}/values lists them all)`
      : "";
  const reason =
    labels.length === 0
      ? `Not a current ${kind} of this dataset: its taxonomy has none.`
      : `Not a current ${kind} of this dataset. Current ${kind}s: ${listed}${more}.`;
  return { index, reason };
};
