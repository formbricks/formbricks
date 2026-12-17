import {
  FEEDBACK_FIELDS,
  RESPONSE_SUBTOPIC_DIMENSION_ID,
  RESPONSE_TOPIC_DIMENSION_ID,
  SUBTOPIC_DIMENSION_ID,
  TOPIC_DIMENSION_ID,
  TOPIC_PATH_SEPARATOR,
  isResponseTopicDimensionId,
  isSubtopicDimensionId,
  isTopicDimensionId,
} from "@/modules/ee/analysis/lib/schema-definition";

/**
 * Logic behind the topic fields in the chart builder (ENG-6990): which pairing of measure and topic field
 * draws nothing, and how a topic filter's values are listed and checked against the current taxonomy.
 */

/** Most values the topic values lookup returns (`FIELD_VALUE_LOOKUP_LIMIT`); a longer list is cut. */
export const TOPIC_VALUES_LOOKUP_LIMIT = 100;

/** A topic field in use and the field of the other kind that suits the chart's measures. */
export type TTopicPairingHint = { from: string; to: string };

/** The same level on the other side of the record/response divide. */
const COUNTERPART: Readonly<Record<string, string>> = {
  [TOPIC_DIMENSION_ID]: RESPONSE_TOPIC_DIMENSION_ID,
  [SUBTOPIC_DIMENSION_ID]: RESPONSE_SUBTOPIC_DIMENSION_ID,
  [RESPONSE_TOPIC_DIMENSION_ID]: TOPIC_DIMENSION_ID,
  [RESPONSE_SUBTOPIC_DIMENSION_ID]: SUBTOPIC_DIMENSION_ID,
};

/** NPS, CSAT, CES and rating measures: the ones that carry a response base. They live on score records. */
const isScoreMeasure = (id: string): boolean =>
  FEEDBACK_FIELDS.measures.find((measure) => measure.id === id)?.responseBaseMeasureId !== undefined;

/** Unique responses and respondents count responses, which is what a response topic is read for. */
const isResponseCountMeasure = (id: string): boolean =>
  id === "FeedbackRecords.uniqueResponses" || id === "FeedbackRecords.uniqueRespondents";

/**
 * The topic fields among `fields` (a chart's groupings, or the fields its filters name) that pair badly with
 * `measures`, each with the suggested field.
 *
 * A score is on another record than the open-text answer a record's own topic belongs to, so a score by the
 * record's Topic or Subtopic finds nothing: use the response's. The reverse is not empty but misleading: a
 * count by a response topic counts every record of the matching responses, and sentiment and emotions sit on
 * the open-text record itself. A chart that also asks for a score or a response count keeps its response
 * topic, since that measure needs it.
 */
export const getTopicPairingHints = (
  measures: readonly string[],
  fields: readonly string[]
): TTopicPairingHint[] => {
  if (measures.length === 0) return [];
  const hasScore = measures.some(isScoreMeasure);
  const onlyRecordLevel = measures.every((id) => !isScoreMeasure(id) && !isResponseCountMeasure(id));
  const hints: TTopicPairingHint[] = [];
  for (const field of new Set(fields)) {
    if (!isTopicDimensionId(field) || hints.some((hint) => hint.from === field)) continue;
    const mismatched = isResponseTopicDimensionId(field) ? onlyRecordLevel : hasScore;
    if (mismatched) hints.push({ from: field, to: COUNTERPART[field] });
  }
  return hints;
};

/** A subtopic value, "Topic › Subtopic", in its two parts; a topic has no subtopic. */
export const splitTopicPath = (value: string): { topic: string; subtopic?: string } => {
  const at = value.indexOf(TOPIC_PATH_SEPARATOR);
  if (at === -1) return { topic: value };
  return { topic: value.slice(0, at), subtopic: value.slice(at + TOPIC_PATH_SEPARATOR.length) };
};

export type TTopicValueOption = { value: string; label: string };
export type TTopicValueGroup = { heading: string | undefined; options: TTopicValueOption[] };

/**
 * The values of a topic field as a pick-list: topics flat, subtopics nested under their topic (the heading)
 * and labelled by the subtopic alone, while the stored value stays the full "Topic › Subtopic".
 */
export const getTopicValueGroups = (field: string, labels: readonly string[]): TTopicValueGroup[] => {
  const sorted = [...labels].sort((a, b) => a.localeCompare(b));
  if (!isSubtopicDimensionId(field)) {
    return [{ heading: undefined, options: sorted.map((value) => ({ value, label: value })) }];
  }
  const groups = new Map<string, TTopicValueOption[]>();
  for (const value of sorted) {
    const { topic, subtopic } = splitTopicPath(value);
    const options = groups.get(topic) ?? [];
    options.push({ value, label: subtopic ?? value });
    groups.set(topic, options);
  }
  return [...groups].map(([heading, options]) => ({ heading, options }));
};

/**
 * The picked values the current taxonomy no longer has: a topic renamed, removed or regenerated since the
 * filter was saved. `current` is what the values lookup answered, undefined until it has. A list cut at the
 * lookup limit may simply not reach the value, so nothing is flagged then; the server still refuses a stale
 * value when the chart is saved or previewed.
 */
export const findStaleTopicValues = (
  picked: readonly string[],
  current: readonly string[] | undefined
): string[] => {
  if (!current || current.length >= TOPIC_VALUES_LOOKUP_LIMIT) return [];
  const known = new Set(current);
  return picked.filter((value) => !known.has(value));
};

/** The topic fields a dataset's field catalog lists, which it does only with an active taxonomy. */
export const toTopicFilterFields = (
  catalogFields: readonly { name: string; filterOperators: readonly string[] }[] | undefined
): { name: string; filterOperators: readonly string[] }[] =>
  (catalogFields ?? [])
    .filter((field) => isTopicDimensionId(field.name))
    .map(({ name, filterOperators }) => ({ name, filterOperators }));
