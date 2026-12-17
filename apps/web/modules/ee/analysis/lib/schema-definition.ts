/**
 * Schema definitions for FeedbackRecords fields.
 * Used by the advanced chart builder to provide field metadata and operators.
 */
import type { TFunction } from "i18next";
import {
  HUB_EMOTION_VALUES,
  HUB_SENTIMENT_VALUES,
  type THubEmotion,
  type THubSentiment,
} from "@formbricks/types/feedback-source";
import { type TDateRangePreset } from "@/lib/date-ranges";

export interface FieldDefinition {
  id: string;
  label: string;
  type: "string" | "number" | "time" | "boolean";
  description?: string;
  isGenerated?: boolean;
}

/** UX grouping for the measures picker — sections are shown in this order. Distinct from the Cube
 * aggregation `type` ("number" covers both averages and scores, which we want as separate sections). */
export type TMeasureGroup = "count" | "average" | "score" | "other";
export const MEASURE_GROUP_ORDER: readonly TMeasureGroup[] = ["score", "average", "count", "other"];

export interface MeasureDefinition {
  id: string;
  label: string;
  type: "count" | "number";
  group: TMeasureGroup;
  description?: string;
  /**
   * Candidate Y-axis maxima (ascending) for measures answered on a bounded rating scale. Charts pin
   * the axis to the smallest candidate that contains the data (e.g. an average of 3.33 on a 1-5
   * rating renders on a 0-5 axis, not a data-driven 0-4 one), so the bar height reads against the
   * question's actual scale. The question's true scale is not stored on feedback records (see
   * ratingAverage below), so multi-candidate lists are a best-effort inference from the data max.
   */
  axisMaxCandidates?: readonly number[];
  /**
   * The full range a score can take (e.g. NPS -100..100). Charts pin the Y-axis to it instead of
   * zooming into the data, so a drop from 40 to 30 does not fill the whole chart height.
   */
  axisDomain?: readonly [number, number];
  /**
   * The count measure that says how many answers this measure is computed from. Charts fetch it
   * alongside the measure and show it as the response base ("Based on 312 NPS answers").
   */
  responseBaseMeasureId?: string;
}

/**
 * Hub enrichment enum vocabularies (migrations 014/015), from `@formbricks/types/feedback-source`,
 * which also builds the v3 feedback-record filter schemas from them. The generated emotion-count
 * measures, the translated value-label maps (typed against these tuples, so additions fail the build
 * until every map is updated), and the ordinal sentiment axis sort all derive from them.
 */
export type TSentimentValue = THubSentiment;
export type TEmotionValue = THubEmotion;

const capitalize = (value: string): string => value.charAt(0).toUpperCase() + value.slice(1);

// "very_positive" -> "veryPositiveCount" (Cube measure id) and "Very positive" (sentence-case label).
const toCountMeasureId = (value: string): string =>
  value.replace(/_([a-z])/g, (_, char: string) => char.toUpperCase());
const toSentenceCase = (value: string): string => capitalize(value.replace(/_/g, " "));

// Display order for emotions as measures/series. Emotions are nominal (no scale), so this is a
// deliberate valence grouping — positive/neutral (joy, surprise) then negative (anger…disgust) —
// chosen for stable, comparable slots across charts rather than any inherent ranking.
export const EMOTION_MEASURE_ORDER = ["joy", "surprise", "anger", "sadness", "fear", "disgust"] as const;

// One structurally identical count measure per emotion; mirrors the <emotion>Count
// measures in the Cube schema (docker/cube/schema/FeedbackRecords.js).
const EMOTION_COUNT_MEASURES: MeasureDefinition[] = EMOTION_MEASURE_ORDER.map((emotion) => ({
  id: `FeedbackRecords.${emotion}Count`,
  label: `Emotion: ${capitalize(emotion)}`,
  type: "count",
  group: "count",
  description: `Number of feedback records tagged with the "${emotion}" emotion`,
}));

// Display order for sentiment as measures/series (chart bars, legend, picker): most positive →
// most negative, with "mixed" last. Distinct from HUB_SENTIMENT_VALUES, which is the low→high
// ordinal order used to sort the sentiment *dimension* axis.
export const SENTIMENT_MEASURE_ORDER = [
  "very_positive",
  "positive",
  "neutral",
  "negative",
  "very_negative",
  "mixed",
] as const;

// One count measure per sentiment label; mirrors the <sentiment>Count measures in the Cube schema.
// Unlike emotions these are mutually exclusive (sentiment is single-valued).
const SENTIMENT_COUNT_MEASURES: MeasureDefinition[] = SENTIMENT_MEASURE_ORDER.map((sentiment) => ({
  id: `FeedbackRecords.${toCountMeasureId(sentiment)}Count`,
  label: `Sentiment: ${toSentenceCase(sentiment)}`,
  type: "count",
  group: "count",
  description: `Number of feedback records with "${sentiment}" sentiment`,
}));

export const VALUE_BAND_DIMENSION_ID = "FeedbackRecords.valueBand";

/**
 * The tokens the Cube `valueBand` dimension emits, positive-first per scale: this is the legend and
 * slice order of a band breakdown. Mirrors the CASE in docker/cube/schema/FeedbackRecords.js.
 */
export const VALUE_BAND_VALUES = [
  "promoter",
  "passive",
  "detractor",
  "satisfied",
  "neutral",
  "dissatisfied",
] as const;

export type TValueBandValue = (typeof VALUE_BAND_VALUES)[number];
export type TValueBandPolarity = "positive" | "neutral" | "negative";

export const isValueBandValue = (value: string): value is TValueBandValue =>
  (VALUE_BAND_VALUES as readonly string[]).includes(value);

export const VALUE_BAND_POLARITY: Record<TValueBandValue, TValueBandPolarity> = {
  promoter: "positive",
  passive: "neutral",
  detractor: "negative",
  satisfied: "positive",
  neutral: "neutral",
  dissatisfied: "negative",
};

const NPS_COUNT_MEASURE_ID = "FeedbackRecords.npsCount";
const CSAT_COUNT_MEASURE_ID = "FeedbackRecords.csatCount";
const CES_COUNT_MEASURE_ID = "FeedbackRecords.cesCount";
const RATING_COUNT_MEASURE_ID = "FeedbackRecords.ratingCount";

export const FEEDBACK_FIELDS = {
  // Ordered by filter/group-by relevance (ENG-1673 follow-up): the fields people reach for most
  // lead the list, so the first entry doubles as the default filter field. Tiers: question →
  // answer values → AI enrichment → source → response context (ENG-1555) → time/language →
  // identifiers & Hub meta.
  dimensions: [
    {
      id: "FeedbackRecords.fieldLabel",
      label: "Field Label",
      type: "string",
      description: "Human-readable label of the question/field",
    },
    {
      id: "FeedbackRecords.fieldType",
      label: "Field Type",
      type: "string",
      description: "Type of feedback field (e.g., nps, text, rating)",
    },
    {
      id: "FeedbackRecords.valueId",
      label: "Value (Option)",
      type: "string",
      description:
        "Recommended for single/multi-select answers: the stable option id keeps one option in one bucket across languages, after a label edit, and for free-text 'other' answers. Charts show the option's label, not the id.",
    },
    {
      id: "FeedbackRecords.valueText",
      label: "Value (Text)",
      type: "string",
      description:
        "Text answer value (open text, or the label of a multiple-choice/categorical answer). Buckets by the exact text, so a translated label, an edited label or a free-text 'other' answer each becomes its own bucket — for choice questions prefer Value (Option). Pair with a fieldType filter to keep types consistent.",
    },
    {
      id: "FeedbackRecords.valueNumber",
      label: "Value (Number)",
      type: "number",
      description:
        "Numeric answer value (NPS 0-10, CSAT 1-5, CES 1-5 or 1-7, rating, number). Pair with a fieldType filter to keep scales consistent.",
    },
    {
      id: VALUE_BAND_DIMENSION_ID,
      label: "Value band",
      type: "string",
      description:
        "Named band of a numeric answer. nps: promoter (9–10), passive (7–8), detractor (0–6). csat: satisfied (4–5), neutral (3), dissatisfied (1–2). Empty for other field types. Pair with a fieldType filter to keep one scale.",
    },
    {
      id: "FeedbackRecords.valueBoolean",
      label: "Value (Boolean)",
      type: "boolean",
      description: "Boolean answer value (yes/no). Pair with a fieldType filter.",
    },
    {
      id: "FeedbackRecords.valueDate",
      label: "Value (Date)",
      type: "time",
      description: "Date answer value. Pair with a fieldType filter.",
    },
    {
      id: "FeedbackRecords.sentiment",
      label: "Sentiment",
      type: "string",
      description:
        "AI-generated sentiment label. Exact values: very_negative, negative, neutral, positive, very_positive, mixed. Empty until a record is enriched.",
    },
    {
      id: "FeedbackRecords.sentimentScore",
      label: "Sentiment Score",
      type: "number",
      description:
        "Signed sentiment polarity score (-1 to 1, negative to positive), set together with the sentiment label. Empty until a record is enriched.",
    },
    {
      id: "FeedbackRecords.emotions",
      label: "Emotions",
      type: "string",
      description:
        'AI-detected emotions as a comma-separated multi-label set from: joy, anger, sadness, fear, surprise, disgust. Filter a single emotion with "contains". Empty until a record is enriched.',
    },
    {
      id: "FeedbackRecords.sourceName",
      label: "Source Name",
      type: "string",
      description: "Human-readable name of the source",
    },
    {
      id: "FeedbackRecords.sourceType",
      label: "Source Type",
      type: "string",
      description: "Source type of the feedback (e.g., nps_campaign, survey)",
    },
    {
      id: "FeedbackRecords.sourceId",
      label: "Source ID",
      type: "string",
      description: "Stable id of the source (e.g. the survey id).",
    },
    {
      id: "FeedbackRecords.metadataDevice",
      label: "Device",
      type: "string",
      description: "Device class the response was answered on (e.g. desktop, mobile)",
    },
    {
      id: "FeedbackRecords.metadataCountry",
      label: "Country",
      type: "string",
      description: "Country the response was collected from, as resolved at collection time",
    },
    {
      id: "FeedbackRecords.metadataSource",
      label: "Channel",
      type: "string",
      description:
        "Channel the response came in through (e.g. link, app, email). Distinct from Source Type, which names the system the record came from (formbricks_survey, csv).",
    },
    {
      id: "FeedbackRecords.metadataSurveyType",
      label: "Survey Type",
      type: "string",
      description:
        "Type of the survey the response came from (link, app, website). Distinct from Source Type, which names the ingesting system.",
    },
    {
      id: "FeedbackRecords.metadataFinished",
      label: "Completed",
      type: "boolean",
      description:
        "Whether the respondent completed the survey. Live ingestion only publishes finished responses, so this is true for everything except records from a historical import run over all responses.",
    },
    {
      id: "FeedbackRecords.metadataDurationSeconds",
      label: "Time To Complete (s)",
      type: "number",
      description:
        "Seconds the respondent took to complete the survey. A response-level value repeated on every record of the submission, so an average across records is weighted by question count.",
    },
    {
      id: "FeedbackRecords.metadataBrowser",
      label: "Browser",
      type: "string",
      description: "Browser reported by the respondent's user agent (e.g. Chrome, Safari)",
    },
    {
      id: "FeedbackRecords.metadataOs",
      label: "Operating System",
      type: "string",
      description: "Operating system reported by the respondent's user agent (e.g. macOS, Android)",
    },
    {
      id: "FeedbackRecords.metadataUrl",
      label: "Page URL",
      type: "string",
      description:
        "Page the survey was answered on, reduced to origin + path — the query string and any personal-link token are stripped at ingestion. One bucket per path, so expect high cardinality.",
    },
    {
      id: "FeedbackRecords.metadataAction",
      label: "Trigger Action",
      type: "string",
      description: "Name of the action that triggered the survey. App surveys only.",
    },
    {
      id: "FeedbackRecords.metadataEndingId",
      label: "Ending",
      type: "string",
      description:
        "Id of the ending the respondent reached — the branch they came out of. Stored as the id, not the ending's text.",
    },
    {
      id: "FeedbackRecords.collectedAt",
      label: "Collected At",
      type: "time",
      description: "Timestamp when the feedback was collected",
    },
    {
      id: "FeedbackRecords.language",
      label: "Language",
      type: "string",
      description: 'Response language code (e.g., "en", "de")',
    },
    {
      id: "FeedbackRecords.fieldId",
      label: "Field ID",
      type: "string",
      description:
        "Stable question/field identifier (the survey element id). Unlike the label it is consistent across languages and duplicate labels, so group or filter by this to treat them as one question.",
    },
    {
      id: "FeedbackRecords.fieldGroupLabel",
      label: "Field Group",
      type: "string",
      description: "Label of the parent composite question for matrix/ranking rows",
    },
    {
      id: "FeedbackRecords.userId",
      label: "User ID",
      type: "string",
      description: "Identifier of the user who provided feedback",
    },
    {
      id: "FeedbackRecords.responseId",
      label: "Response ID",
      type: "string",
      description: "Unique identifier linking related feedback records",
    },
    {
      id: "FeedbackRecords.createdAt",
      label: "Created At",
      type: "time",
      description: "Timestamp when the feedback record was created in Hub",
    },
    {
      id: "FeedbackRecords.updatedAt",
      label: "Updated At",
      type: "time",
      description: "Timestamp when the feedback record was last updated in Hub",
    },
  ] as FieldDefinition[],
  measures: [
    {
      id: "FeedbackRecords.count",
      label: "Feedback Records",
      type: "count",
      group: "count",
      description: "Total number of feedback records",
    },
    {
      id: "FeedbackRecords.uniqueRespondents",
      label: "Unique respondents",
      type: "number",
      group: "count",
      description:
        "Unique identified people who gave feedback, deduplicated by person — one respondent answering 3 questions counts once. Anonymous feedback (no identified respondent) isn't counted here, even though it counts as a Feedback Record.",
    },
    {
      id: "FeedbackRecords.uniqueResponses",
      label: "Unique responses",
      type: "number",
      group: "count",
      description:
        "Unique survey submissions, deduplicated by submission — one respondent submitting twice counts twice",
    },
    {
      id: "FeedbackRecords.npsScore",
      label: "NPS: Score",
      type: "number",
      group: "score",
      description: "Net Promoter Score: ((Promoters - Detractors) / Answered NPS responses) * 100",
      axisDomain: [-100, 100],
      responseBaseMeasureId: NPS_COUNT_MEASURE_ID,
    },
    {
      id: "FeedbackRecords.npsAverage",
      label: "NPS: Average",
      type: "number",
      group: "average",
      description: "Average NPS rating (0-10)",
      axisMaxCandidates: [10],
      responseBaseMeasureId: NPS_COUNT_MEASURE_ID,
    },
    {
      id: "FeedbackRecords.promoterCount",
      label: "NPS: Promoters",
      type: "count",
      group: "count",
      description: "Number of NPS promoters (score >= 9; NPS scale is 0-10)",
      responseBaseMeasureId: NPS_COUNT_MEASURE_ID,
    },
    {
      id: "FeedbackRecords.passiveCount",
      label: "NPS: Passives",
      type: "count",
      group: "count",
      description: "Number of NPS passives (score >= 7 and < 9; NPS scale is 0-10)",
      responseBaseMeasureId: NPS_COUNT_MEASURE_ID,
    },
    {
      id: NPS_COUNT_MEASURE_ID,
      label: "NPS: Records",
      type: "count",
      group: "count",
      description:
        "Answered NPS responses (field_type = 'nps' with a numeric value). The denominator of npsScore.",
      responseBaseMeasureId: NPS_COUNT_MEASURE_ID,
    },
    {
      id: "FeedbackRecords.detractorCount",
      label: "NPS: Detractors",
      type: "count",
      group: "count",
      description: "Number of NPS detractors (score < 7; NPS scale is 0-10)",
      responseBaseMeasureId: NPS_COUNT_MEASURE_ID,
    },
    {
      id: "FeedbackRecords.csatScore",
      label: "CSAT: Score",
      type: "number",
      group: "score",
      description: "CSAT Score: % of answered CSAT responses scoring >= 4 (CSAT scale is 1-5)",
      axisDomain: [0, 100],
      responseBaseMeasureId: CSAT_COUNT_MEASURE_ID,
    },
    {
      id: "FeedbackRecords.csatAverage",
      label: "CSAT: Average",
      type: "number",
      group: "average",
      description: "Average CSAT rating (1-5)",
      axisMaxCandidates: [5],
      responseBaseMeasureId: CSAT_COUNT_MEASURE_ID,
    },
    {
      id: "FeedbackRecords.csatSatisfiedCount",
      label: "CSAT: Satisfied",
      type: "count",
      group: "count",
      description: "Number of satisfied CSAT responses (score >= 4; CSAT scale is 1-5)",
      responseBaseMeasureId: CSAT_COUNT_MEASURE_ID,
    },
    {
      id: "FeedbackRecords.csatDissatisfiedCount",
      label: "CSAT: Dissatisfied",
      type: "count",
      group: "count",
      description: "Number of dissatisfied CSAT responses (score < 3; CSAT scale is 1-5)",
      responseBaseMeasureId: CSAT_COUNT_MEASURE_ID,
    },
    {
      id: "FeedbackRecords.csatNeutralCount",
      label: "CSAT: Neutral",
      type: "count",
      group: "count",
      description: "Number of neutral CSAT responses (score >= 3 and < 4; CSAT scale is 1-5)",
      responseBaseMeasureId: CSAT_COUNT_MEASURE_ID,
    },
    {
      id: "FeedbackRecords.csatCount",
      label: "CSAT: Records",
      type: "count",
      group: "count",
      description: "Number of answered feedback records from CSAT questions (dismissed excluded)",
      responseBaseMeasureId: CSAT_COUNT_MEASURE_ID,
    },
    {
      id: "FeedbackRecords.cesAverage",
      label: "CES: Average",
      type: "number",
      group: "average",
      description: "Average CES rating (scale is 1-5 or 1-7 depending on the question)",
      axisMaxCandidates: [5, 7],
      responseBaseMeasureId: CES_COUNT_MEASURE_ID,
    },
    {
      id: "FeedbackRecords.cesCount",
      label: "CES: Records",
      type: "count",
      group: "count",
      description: "Number of answered feedback records from CES questions (dismissed excluded)",
      responseBaseMeasureId: CES_COUNT_MEASURE_ID,
    },
    {
      id: "FeedbackRecords.ratingAverage",
      label: "Rating: Average",
      type: "number",
      group: "average",
      description: "Average rating value (scale depends on the question, e.g. 1-5 or 1-10)",
      // Feedback records don't store the question's rating scale (transform.ts writes only
      // value_number), so pin to the smallest standard rating scale that contains the data
      // (ENG-1796). A 1-10 question whose averages stay <= 7 will render on a 0-7 axis until
      // the scale is ingested as record metadata - see the measure docs on axisMaxCandidates.
      axisMaxCandidates: [5, 7, 10],
      responseBaseMeasureId: RATING_COUNT_MEASURE_ID,
    },
    {
      id: "FeedbackRecords.ratingCount",
      label: "Rating: Records",
      type: "count",
      group: "count",
      description: "Number of answered feedback records from rating questions (dismissed excluded)",
      responseBaseMeasureId: RATING_COUNT_MEASURE_ID,
    },
    {
      id: "FeedbackRecords.sentimentAverage",
      label: "Sentiment: Average",
      type: "number",
      group: "average",
      description:
        'Average sentiment score (-1 to 1, negative to positive) across enriched records. "mixed" records score near 0 and are included.',
    },
    ...SENTIMENT_COUNT_MEASURES,
    ...EMOTION_COUNT_MEASURES,
  ] as MeasureDefinition[],
};

export const FEEDBACK_MEASURE_IDS: string[] = FEEDBACK_FIELDS.measures.map((m) => m.id);

/** The fixed Y-axis range of a bounded score (see MeasureDefinition.axisDomain), or undefined. */
export const getMeasureAxisDomain = (measureId: string): readonly [number, number] | undefined =>
  FEEDBACK_FIELDS.measures.find((m) => m.id === measureId)?.axisDomain;

/**
 * The one count that is the response base of every measure on a chart, or undefined when there is
 * none: a measure without a base (a generic count) or two measures with different bases (NPS next to
 * CSAT) would make a single "Based on N answers" line wrong for part of the chart.
 */
export const getResponseBaseMeasureId = (measureIds: readonly string[]): string | undefined => {
  if (measureIds.length === 0) return undefined;
  const bases = new Set(
    measureIds.map((id) => FEEDBACK_FIELDS.measures.find((m) => m.id === id)?.responseBaseMeasureId)
  );
  if (bases.size !== 1) return undefined;
  const [base] = bases;
  return base;
};

export type TResponseBaseFamily = "nps" | "csat" | "ces" | "rating";

const RESPONSE_BASE_FAMILIES = new Map<string, TResponseBaseFamily>([
  [NPS_COUNT_MEASURE_ID, "nps"],
  [CSAT_COUNT_MEASURE_ID, "csat"],
  [CES_COUNT_MEASURE_ID, "ces"],
  [RATING_COUNT_MEASURE_ID, "rating"],
]);

/** Which answer type a response base counts — picks the noun in "Based on N NPS answers". */
export const getResponseBaseFamily = (baseMeasureId: string): TResponseBaseFamily | undefined =>
  RESPONSE_BASE_FAMILIES.get(baseMeasureId);

/** Candidate Y-axis maxima for fixed-scale measures (see MeasureDefinition.axisMaxCandidates),
 * or undefined for measures whose axis should stay data-driven. */
export const getMeasureAxisMaxCandidates = (measureId: string): readonly number[] | undefined =>
  FEEDBACK_FIELDS.measures.find((m) => m.id === measureId)?.axisMaxCandidates;

/**
 * True for a measure computed *over* the responses in a group — a score or an average — rather
 * than by counting them. The distinction decides what an empty group means: a count genuinely
 * counted zero there, while a ratio has nothing to divide, so it has no value at all. It also
 * decides whether per-group values can be folded into one, since ratios cannot be added.
 *
 * False for anything not in the schema, so an unrecognized column keeps the additive treatment.
 */
export const isRatioMeasure = (measureId: string): boolean => {
  const group = FEEDBACK_FIELDS.measures.find((m) => m.id === measureId)?.group;
  return group === "score" || group === "average";
};

export const FEEDBACK_DIMENSION_IDS: string[] = FEEDBACK_FIELDS.dimensions.map((d) => d.id);

export const FEEDBACK_TIME_DIMENSION_IDS: string[] = FEEDBACK_FIELDS.dimensions
  .filter((d) => d.type === "time")
  .map((d) => d.id);

export const SENTIMENT_DIMENSION_ID = "FeedbackRecords.sentiment";
export const EMOTIONS_DIMENSION_ID = "FeedbackRecords.emotions";
export const LANGUAGE_DIMENSION_ID = "FeedbackRecords.language";
export const VALUE_TEXT_DIMENSION_ID = "FeedbackRecords.valueText";
export const VALUE_ID_DIMENSION_ID = "FeedbackRecords.valueId";

// ── Current taxonomy topics (ENG-6989) ──────────────────────────────────────────────────────────────
export const TOPIC_DIMENSION_ID = "FeedbackRecords.topic";
export const SUBTOPIC_DIMENSION_ID = "FeedbackRecords.subtopic";
export const RESPONSE_TOPIC_DIMENSION_ID = "FeedbackRecords.responseTopic";
export const RESPONSE_SUBTOPIC_DIMENSION_ID = "FeedbackRecords.responseSubtopic";

/** Joins a topic and its subtopic in a subtopic value, as Cube writes it: "Billing › Refunds". */
export const TOPIC_PATH_SEPARATOR = " › ";

/**
 * The dataset's current taxonomy topics, level 1 (topic) and level 2 (subtopic), as chart dimensions.
 * Cube reads them from Hub's taxonomy_current_record_topics view when a chart is queried.
 *
 * Not in FEEDBACK_FIELDS: the builder and the AI generator offer every entry there to every dataset,
 * and these only mean something for a dataset with an active taxonomy. A dataset's catalog adds them
 * (`getChartFieldCatalog`) the way it adds its embedded-data keys.
 *
 * Two pairs, because a chart asks one of two questions. The record's own topic only exists on a
 * classified open-text answer, so it goes with count, sentiment and emotions. Scores live on other
 * records of the same response, so NPS by topic needs the topics of the response.
 */
export const TOPIC_FIELDS: readonly FieldDefinition[] = [
  {
    id: TOPIC_DIMENSION_ID,
    label: "Topic",
    type: "string",
    description:
      "The record's own current topic (level 1) in the dataset's taxonomy. Only classified open-text answers have one; empty for every other record, outliers included. Use it with count, sentiment and emotions.",
  },
  {
    id: SUBTOPIC_DIMENSION_ID,
    label: "Subtopic",
    type: "string",
    description: `The record's own current subtopic (level 2), written "Topic${TOPIC_PATH_SEPARATOR}Subtopic". Empty when the record has no current topic. Use it with count, sentiment and emotions.`,
  },
  {
    id: RESPONSE_TOPIC_DIMENSION_ID,
    label: "Response topic",
    type: "string",
    description:
      "The current topics of the open-text answers in the same response. Use it with NPS, CSAT, CES, rating and unique responses. A response with answers in two topics counts once under each, so rows can add up to more than the total; count counts every record of the matching responses, so use unique responses for topic volume. Filter with equals, set or notSet. Equals keeps the responses that mention any of its topics; a query takes one such condition across Response topic and Response subtopic, so responses that mention all of several topics cannot be kept.",
  },
  {
    id: RESPONSE_SUBTOPIC_DIMENSION_ID,
    label: "Response subtopic",
    type: "string",
    description: `The current subtopics of the open-text answers in the same response, written "Topic${TOPIC_PATH_SEPARATOR}Subtopic". Counts and filters like Response topic, and shares its one equals condition.`,
  },
];

export const TOPIC_DIMENSION_IDS: readonly string[] = TOPIC_FIELDS.map((field) => field.id);

const TOPIC_DIMENSION_ID_SET: ReadonlySet<string> = new Set(TOPIC_DIMENSION_IDS);

export const isTopicDimensionId = (id: string): boolean => TOPIC_DIMENSION_ID_SET.has(id);

/** The pair that reads the topics of every answer in the response, not the record's own. */
export const isResponseTopicDimensionId = (id: string): boolean =>
  id === RESPONSE_TOPIC_DIMENSION_ID || id === RESPONSE_SUBTOPIC_DIMENSION_ID;

/** The pair whose values are subtopics, "Topic › Subtopic", rather than topics. */
export const isSubtopicDimensionId = (id: string): boolean =>
  id === SUBTOPIC_DIMENSION_ID || id === RESPONSE_SUBTOPIC_DIMENSION_ID;

/**
 * Filter operators of a response-topic field. It joins every answer of the response, so `notEquals
 * Billing` would keep a response that mentions Billing and anything else — "has another topic", not
 * "does not mention Billing". Only the operators that mean what they say are offered.
 */
export const RESPONSE_TOPIC_FILTER_OPERATORS: readonly FilterOperator[] = ["equals", "set", "notSet"];

export const isSentimentValue = (value: string): value is TSentimentValue =>
  (HUB_SENTIMENT_VALUES as readonly string[]).includes(value);

/** Map a sentiment count measure id (e.g. "FeedbackRecords.veryPositiveCount") back to its enum
 * value. Charts use this to give the sentiment count series the same semantic colors as the
 * sentiment dimension buckets. Returns undefined for every other measure. */
export const getSentimentValueForMeasureId = (measureId: string): TSentimentValue | undefined =>
  HUB_SENTIMENT_VALUES.find((value) => measureId === `FeedbackRecords.${toCountMeasureId(value)}Count`);

export const isEmotionValue = (value: string): value is TEmotionValue =>
  (HUB_EMOTION_VALUES as readonly string[]).includes(value);

/** Map an emotion count measure id (e.g. "FeedbackRecords.joyCount") back to its emotion. Charts use
 * this to give each emotion series its fixed color. Undefined for every other measure. */
export const getEmotionValueForMeasureId = (measureId: string): TEmotionValue | undefined =>
  HUB_EMOTION_VALUES.find((value) => measureId === `FeedbackRecords.${value}Count`);

/** Sentiment/emotions are populated by AI enrichment, so their values are empty until a record is
 * enriched. Charts special-case that empty bucket (a "Not enriched" label + neutral gray). */
export const isEnrichmentDimensionId = (dimensionId: string): boolean =>
  dimensionId === SENTIMENT_DIMENSION_ID || dimensionId === EMOTIONS_DIMENSION_ID;

const isEmptyDimensionValue = (value: unknown): boolean =>
  value == null || (typeof value === "string" && value.trim().length === 0);

/** True for a chart row in the "not enriched" bucket: an enrichment dimension whose value is empty
 * because the record hasn't been AI-enriched yet. Drives both the label and the gray coloring. */
export const isNotEnrichedDimensionValue = (dimensionId: string, value: unknown): boolean =>
  isEnrichmentDimensionId(dimensionId) && isEmptyDimensionValue(value);

/**
 * The empty bucket of a topic field: no current topic (an answer that was not classified, a record that is
 * not open text, a response without a topic). Named on its own rather than through
 * `isEnrichmentDimensionId`, which would call it "Not enriched" (ENG-6990).
 */
export const isUnclassifiedTopicDimensionValue = (dimensionId: string, value: unknown): boolean =>
  isTopicDimensionId(dimensionId) && isEmptyDimensionValue(value);

/** Grouping by language yields an unlabelled bucket beside the explicit codes, and it has more than
 * one cause: a survey response in its own default language stores no code (transform.ts only writes
 * `language` when it is not "default"), and a review, support or manually entered record may never
 * have captured one at all. It is a real group rather than missing data, so it gets a name — but a
 * neutral one, since "default language" would assert a language those other records never had. */
export const isUnspecifiedLanguageDimensionValue = (dimensionId: string, value: unknown): boolean =>
  dimensionId === LANGUAGE_DIMENSION_ID && isEmptyDimensionValue(value);

// The label maps are typed against the enum tuples, so extending
// HUB_SENTIMENT_VALUES / HUB_EMOTION_VALUES without adding the matching label is a
// compile error. Keys stay literal t() calls so the i18n scanner can detect them.
const getTranslatedSentimentValueLabel = (value: string, t: TFunction): string | undefined => {
  const labels: Record<TSentimentValue, string> = {
    very_negative: t("workspace.analysis.charts.sentiment_value_very_negative"),
    negative: t("workspace.analysis.charts.sentiment_value_negative"),
    neutral: t("workspace.analysis.charts.sentiment_value_neutral"),
    positive: t("workspace.analysis.charts.sentiment_value_positive"),
    very_positive: t("workspace.analysis.charts.sentiment_value_very_positive"),
    mixed: t("workspace.analysis.charts.sentiment_value_mixed"),
  };
  return isSentimentValue(value) ? labels[value] : undefined;
};

const getTranslatedEmotionValueLabel = (value: string, t: TFunction): string | undefined => {
  const labels: Record<TEmotionValue, string> = {
    joy: t("workspace.analysis.charts.emotion_value_joy"),
    anger: t("workspace.analysis.charts.emotion_value_anger"),
    sadness: t("workspace.analysis.charts.emotion_value_sadness"),
    fear: t("workspace.analysis.charts.emotion_value_fear"),
    surprise: t("workspace.analysis.charts.emotion_value_surprise"),
    disgust: t("workspace.analysis.charts.emotion_value_disgust"),
  };
  return isEmotionValue(value) ? labels[value] : undefined;
};

const getTranslatedValueBandLabel = (value: string, t: TFunction): string | undefined => {
  const labels: Record<TValueBandValue, string> = {
    promoter: t("workspace.analysis.charts.value_band_promoter"),
    passive: t("workspace.analysis.charts.value_band_passive"),
    detractor: t("workspace.analysis.charts.value_band_detractor"),
    satisfied: t("workspace.analysis.charts.value_band_satisfied"),
    neutral: t("workspace.analysis.charts.value_band_neutral"),
    dissatisfied: t("workspace.analysis.charts.value_band_dissatisfied"),
  };
  return isValueBandValue(value) ? labels[value] : undefined;
};

/**
 * Translate an enum dimension value for display (chart axes, tooltips, tables).
 * Emotions values are comma-separated multi-label sets, so each token is translated
 * individually. Empty sentiment/emotions values are labeled "Not enriched" instead of
 * left blank. Returns undefined for non-enum dimensions or unknown values so callers
 * can fall back to their generic formatting.
 */
export function getTranslatedDimensionValueLabel(
  dimensionId: string,
  value: unknown,
  t: TFunction
): string | undefined {
  if (isNotEnrichedDimensionValue(dimensionId, value)) {
    return t("workspace.analysis.charts.not_enriched");
  }
  if (isUnclassifiedTopicDimensionValue(dimensionId, value)) {
    return t("workspace.analysis.charts.topic_value_unclassified");
  }
  if (isUnspecifiedLanguageDimensionValue(dimensionId, value)) {
    return t("workspace.analysis.charts.language_value_unspecified");
  }
  if (typeof value !== "string" || value.length === 0) return undefined;
  if (dimensionId === SENTIMENT_DIMENSION_ID) {
    return getTranslatedSentimentValueLabel(value, t);
  }
  if (dimensionId === VALUE_BAND_DIMENSION_ID) {
    return getTranslatedValueBandLabel(value, t);
  }
  if (dimensionId === EMOTIONS_DIMENSION_ID) {
    const tokens = value.split(",").map((token) => token.trim());
    const labels = tokens.map((token) => getTranslatedEmotionValueLabel(token, t));
    if (labels.includes(undefined)) return undefined;
    return labels.join(", ");
  }
  return undefined;
}

// Sentiment count measure ids in the sentiment *scale* order (very_negative → very_positive,
// mixed last) — the order the sentiment dimension axis uses.
const SENTIMENT_COUNT_MEASURE_IDS_BY_SCALE: string[] = HUB_SENTIMENT_VALUES.map(
  (value) => `FeedbackRecords.${toCountMeasureId(value)}Count`
);

/**
 * Sort measure ids for a per-measure category axis (measure-only bar charts, where each
 * measure is its own bar). Sentiment count measures follow the sentiment scale order so the
 * pivoted chart reads in the same direction (and with the same per-slot colors) as a chart
 * grouped by the sentiment dimension — not the positive-first SENTIMENT_MEASURE_ORDER used
 * for series/legend lists. Other measures keep their relative order after them.
 */
export function sortMeasureIdsForCategoryAxis(measureIds: string[]): string[] {
  const rank = (id: string): number => {
    const index = SENTIMENT_COUNT_MEASURE_IDS_BY_SCALE.indexOf(id);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  };
  return [...measureIds].sort((a, b) => rank(a) - rank(b));
}

/**
 * Short x-axis label for a per-measure category axis (measure-only bar charts, where each
 * measure is its own bar). Sentiment/emotion count measures reuse their enum value label
 * ("Very positive") — the full measure label ("Sentiment: Very positive") is too wide for
 * ticks, so recharts drops the overlapping ones and leaves bars unlabelled. Other measures
 * fall back to their full column header.
 */
export function getMeasureAxisLabel(measureId: string, t: TFunction): string {
  const sentiment = SENTIMENT_MEASURE_ORDER.find(
    (value) => `FeedbackRecords.${toCountMeasureId(value)}Count` === measureId
  );
  const emotion = EMOTION_MEASURE_ORDER.find((value) => `FeedbackRecords.${value}Count` === measureId);
  return (
    (sentiment ? getTranslatedSentimentValueLabel(sentiment, t) : undefined) ??
    (emotion ? getTranslatedEmotionValueLabel(emotion, t) : undefined) ??
    formatCubeColumnHeader(measureId, t)
  );
}

const sortRowsByOrder = <T extends Record<string, unknown>>(
  rows: T[],
  dimensionId: string,
  order: readonly string[]
): T[] => {
  const rank = (row: T): number => {
    const value = row[dimensionId];
    const index = typeof value === "string" ? order.indexOf(value) : -1;
    return index === -1 ? order.length : index;
  };
  return [...rows].sort((a, b) => rank(a) - rank(b));
};

/**
 * Sort chart rows into an enum dimension's own order when it is the x-axis: sentiment by its scale
 * (very_negative → very_positive, mixed last), value bands positive-first (promoter → detractor).
 * Unknown values keep their relative position at the end; other dimensions are returned unchanged.
 */
export function sortRowsByEnumDimension<T extends Record<string, unknown>>(
  rows: T[],
  dimensionId: string
): T[] {
  if (dimensionId === SENTIMENT_DIMENSION_ID) return sortRowsByOrder(rows, dimensionId, HUB_SENTIMENT_VALUES);
  if (dimensionId === VALUE_BAND_DIMENSION_ID) return sortRowsByOrder(rows, dimensionId, VALUE_BAND_VALUES);
  return rows;
}

/**
 * String dimensions whose distinct values are low-cardinality enough to offer as a
 * pick-list in the filter UI instead of free-text entry. Picking a stored value
 * guarantees an exact match for the `equals` / `notEquals` operators. High-cardinality
 * free-text dimensions (e.g. valueText) are intentionally excluded.
 */
export const SELECTABLE_VALUE_DIMENSION_IDS = [
  "FeedbackRecords.sourceId",
  "FeedbackRecords.sourceName",
  "FeedbackRecords.sourceType",
  "FeedbackRecords.language",
  "FeedbackRecords.fieldType",
  "FeedbackRecords.fieldLabel",
  "FeedbackRecords.fieldGroupLabel",
  // Sentiment stores a fixed enum of machine tokens, so picked values are exact-match
  // safe. Emotions is excluded on purpose: values are stored as comma-separated
  // multi-label sets, so `equals` on a picked combination is a trap — filter it with
  // `contains` instead.
  SENTIMENT_DIMENSION_ID,
  // A fixed enum of six machine tokens, like sentiment.
  VALUE_BAND_DIMENSION_ID,
  // Response context (ENG-1555). Every one of these buckets into a small, stable set — user-agent
  // classes, a country, a channel, an author-defined ending. metadataUrl is excluded for the same
  // reason valueText is: one bucket per path is not a pick-list.
  "FeedbackRecords.metadataSource",
  "FeedbackRecords.metadataSurveyType",
  "FeedbackRecords.metadataBrowser",
  "FeedbackRecords.metadataOs",
  "FeedbackRecords.metadataDevice",
  "FeedbackRecords.metadataCountry",
  "FeedbackRecords.metadataAction",
  "FeedbackRecords.metadataEndingId",
  // The dataset's current topic labels (ENG-6989), a short list a taxonomy names.
  TOPIC_DIMENSION_ID,
  SUBTOPIC_DIMENSION_ID,
  RESPONSE_TOPIC_DIMENSION_ID,
  RESPONSE_SUBTOPIC_DIMENSION_ID,
] as const;

export type TSelectableValueDimensionId = (typeof SELECTABLE_VALUE_DIMENSION_IDS)[number];

export const isSelectableValueDimension = (id: string): id is TSelectableValueDimensionId =>
  (SELECTABLE_VALUE_DIMENSION_IDS as readonly string[]).includes(id);

/**
 * Dimensions whose stored values are ids that a survey gives a name to: an option id, a survey id as the
 * source id, an ending id. Where a list shows them, it shows each id's label (`resolveDatasetValueLabels`).
 */
const LABELLED_VALUE_DIMENSION_IDS: ReadonlySet<string> = new Set([
  VALUE_ID_DIMENSION_ID,
  "FeedbackRecords.sourceId",
  "FeedbackRecords.metadataEndingId",
]);

export const isLabelledValueDimension = (id: string): boolean => LABELLED_VALUE_DIMENSION_IDS.has(id);

export type FilterOperator =
  | "equals"
  | "notEquals"
  | "contains"
  | "notContains"
  | "set"
  | "notSet"
  | "gt"
  | "gte"
  | "lt"
  | "lte";

export const FILTER_OPERATORS: Record<string, FilterOperator[]> = {
  string: ["equals", "notEquals", "contains", "notContains", "set", "notSet"],
  number: ["equals", "notEquals", "gt", "gte", "lt", "lte", "set", "notSet"],
  time: ["equals", "notEquals", "gt", "gte", "lt", "lte", "set", "notSet"],
  boolean: ["equals", "notEquals", "set", "notSet"],
};

export const TIME_GRANULARITIES = ["hour", "day", "week", "month", "quarter", "year"] as const;

export type TimeGranularity = (typeof TIME_GRANULARITIES)[number];

export const GRANULARITY_LABELS: Record<string, string> = {
  hour: "Hour",
  day: "Day",
  week: "Week",
  month: "Month",
  quarter: "Quarter",
  year: "Year",
};

/**
 * Get filter operators for a given field type.
 */
export function getFilterOperatorsForType(type: "string" | "number" | "time" | "boolean"): FilterOperator[] {
  return FILTER_OPERATORS[type] || FILTER_OPERATORS.string;
}

/**
 * Get field definition by ID: a FEEDBACK_FIELDS dimension or measure, or a topic field (which is not
 * offered to every dataset, but is named by its label wherever a query uses it).
 */
export function getFieldById(id: string): FieldDefinition | MeasureDefinition | undefined {
  const dimension = FEEDBACK_FIELDS.dimensions.find((d) => d.id === id);
  if (dimension) return dimension;
  return FEEDBACK_FIELDS.measures.find((m) => m.id === id) ?? TOPIC_FIELDS.find((field) => field.id === id);
}

/**
 * Translate a field/measure ID. Each t() call uses a literal key so the i18n scanner can detect it.
 */
/**
 * Translated description for the members whose copy guides a chart-building decision — two
 * dimensions (Value (Option) vs Value (Text)) and the three count measures a user has to choose
 * between. The rest of the schema descriptions are still the inline English in FEEDBACK_FIELDS, so
 * this falls back to that rather than showing a key.
 */
export function getTranslatedFieldDescription(
  id: string,
  fallback: string | undefined,
  t: TFunction
): string | undefined {
  // A `Map`, not an object literal: `descriptions[id]` resolves inherited members, so an id of
  // "constructor" or "toString" returned a function where a description string was expected. Same
  // lookup shape #8985 converted for the same reason. Not reachable from today's call sites — they
  // all pass ids from the hardcoded FEEDBACK_FIELDS arrays — but it costs nothing to close.
  const descriptions = new Map<string, string>([
    ["FeedbackRecords.valueId", t("workspace.analysis.charts.field_description_value_option")],
    ["FeedbackRecords.valueText", t("workspace.analysis.charts.field_description_value_text")],
    ["FeedbackRecords.count", t("workspace.analysis.charts.field_description_count")],
    [
      "FeedbackRecords.uniqueRespondents",
      t("workspace.analysis.charts.field_description_unique_respondents"),
    ],
    ["FeedbackRecords.uniqueResponses", t("workspace.analysis.charts.field_description_unique_responses")],
    // Two response-context dimensions read wrong without their caveat: "Completed" is true for
    // everything the live pipeline publishes, and the duration is a per-response value repeated on
    // each of the submission's records.
    ["FeedbackRecords.metadataFinished", t("workspace.analysis.charts.field_description_completed")],
    [
      "FeedbackRecords.metadataDurationSeconds",
      t("workspace.analysis.charts.field_description_time_to_complete"),
    ],
    [TOPIC_DIMENSION_ID, t("workspace.analysis.charts.field_description_topic")],
    [SUBTOPIC_DIMENSION_ID, t("workspace.analysis.charts.field_description_subtopic")],
    [RESPONSE_TOPIC_DIMENSION_ID, t("workspace.analysis.charts.field_description_response_topic")],
    [RESPONSE_SUBTOPIC_DIMENSION_ID, t("workspace.analysis.charts.field_description_response_subtopic")],
  ]);
  return descriptions.get(id) ?? fallback;
}

export function getTranslatedFieldLabel(id: string, t: TFunction): string {
  const labels: Record<string, string> = {
    "FeedbackRecords.sourceType": t("workspace.analysis.charts.field_label_source_type"),
    "FeedbackRecords.sourceName": t("workspace.analysis.charts.field_label_source_name"),
    "FeedbackRecords.sourceId": t("workspace.analysis.charts.field_label_source_id"),
    "FeedbackRecords.fieldType": t("workspace.analysis.charts.field_label_field_type"),
    "FeedbackRecords.fieldLabel": t("workspace.analysis.charts.field_label_field_label"),
    "FeedbackRecords.fieldGroupLabel": t("workspace.analysis.charts.field_label_field_group"),
    "FeedbackRecords.fieldId": t("workspace.analysis.charts.field_label_field_id"),
    "FeedbackRecords.language": t("workspace.analysis.charts.field_label_language"),
    "FeedbackRecords.sentiment": t("workspace.analysis.charts.field_label_sentiment"),
    "FeedbackRecords.sentimentScore": t("workspace.analysis.charts.field_label_sentiment_score"),
    "FeedbackRecords.emotions": t("workspace.analysis.charts.field_label_emotions"),
    "FeedbackRecords.userId": t("workspace.analysis.charts.field_label_user_identifier"),
    "FeedbackRecords.responseId": t("workspace.analysis.charts.field_label_response_id"),
    "FeedbackRecords.valueNumber": t("workspace.analysis.charts.field_label_value_number"),
    [VALUE_BAND_DIMENSION_ID]: t("workspace.analysis.charts.field_label_value_band"),
    "FeedbackRecords.valueText": t("workspace.analysis.charts.field_label_value_text"),
    "FeedbackRecords.valueId": t("workspace.analysis.charts.field_label_value_option"),
    "FeedbackRecords.valueBoolean": t("workspace.analysis.charts.field_label_value_boolean"),
    "FeedbackRecords.valueDate": t("workspace.analysis.charts.field_label_value_date"),
    "FeedbackRecords.metadataSource": t("workspace.analysis.charts.field_label_response_channel"),
    "FeedbackRecords.metadataUrl": t("workspace.analysis.charts.field_label_page_url"),
    "FeedbackRecords.metadataBrowser": t("workspace.analysis.charts.field_label_browser"),
    "FeedbackRecords.metadataOs": t("workspace.analysis.charts.field_label_operating_system"),
    "FeedbackRecords.metadataDevice": t("workspace.analysis.charts.field_label_device"),
    "FeedbackRecords.metadataCountry": t("workspace.analysis.charts.field_label_country"),
    "FeedbackRecords.metadataAction": t("workspace.analysis.charts.field_label_trigger_action"),
    "FeedbackRecords.metadataFinished": t("workspace.analysis.charts.field_label_completed"),
    "FeedbackRecords.metadataDurationSeconds": t("workspace.analysis.charts.field_label_time_to_complete"),
    "FeedbackRecords.metadataEndingId": t("workspace.analysis.charts.field_label_ending"),
    "FeedbackRecords.metadataSurveyType": t("workspace.analysis.charts.field_label_survey_type"),
    "FeedbackRecords.collectedAt": t("workspace.analysis.charts.field_label_collected_at"),
    "FeedbackRecords.createdAt": t("workspace.analysis.charts.field_label_created_at"),
    "FeedbackRecords.updatedAt": t("workspace.analysis.charts.field_label_updated_at"),
    "FeedbackRecords.count": t("workspace.analysis.charts.field_label_count"),
    "FeedbackRecords.uniqueRespondents": t("workspace.analysis.charts.field_label_unique_respondents"),
    "FeedbackRecords.uniqueResponses": t("workspace.analysis.charts.field_label_unique_responses"),
    "FeedbackRecords.npsScore": t("workspace.analysis.charts.field_label_nps_score"),
    "FeedbackRecords.npsAverage": t("workspace.analysis.charts.field_label_nps_average"),
    "FeedbackRecords.promoterCount": t("workspace.analysis.charts.field_label_promoter_count"),
    "FeedbackRecords.passiveCount": t("workspace.analysis.charts.field_label_passive_count"),
    "FeedbackRecords.detractorCount": t("workspace.analysis.charts.field_label_detractor_count"),
    [NPS_COUNT_MEASURE_ID]: t("workspace.analysis.charts.field_label_nps_count"),
    "FeedbackRecords.csatScore": t("workspace.analysis.charts.field_label_csat_score"),
    "FeedbackRecords.csatAverage": t("workspace.analysis.charts.field_label_csat_average"),
    "FeedbackRecords.csatSatisfiedCount": t("workspace.analysis.charts.field_label_csat_satisfied_count"),
    "FeedbackRecords.csatDissatisfiedCount": t(
      "workspace.analysis.charts.field_label_csat_dissatisfied_count"
    ),
    "FeedbackRecords.csatNeutralCount": t("workspace.analysis.charts.field_label_csat_neutral_count"),
    "FeedbackRecords.csatCount": t("workspace.analysis.charts.field_label_csat_count"),
    "FeedbackRecords.cesAverage": t("workspace.analysis.charts.field_label_ces_average"),
    "FeedbackRecords.cesCount": t("workspace.analysis.charts.field_label_ces_count"),
    "FeedbackRecords.ratingAverage": t("workspace.analysis.charts.field_label_rating_average"),
    "FeedbackRecords.ratingCount": t("workspace.analysis.charts.field_label_rating_count"),
    "FeedbackRecords.sentimentAverage": t("workspace.analysis.charts.field_label_sentiment_average"),
    "FeedbackRecords.veryNegativeCount": t("workspace.analysis.charts.field_label_very_negative_count"),
    "FeedbackRecords.negativeCount": t("workspace.analysis.charts.field_label_negative_count"),
    "FeedbackRecords.neutralCount": t("workspace.analysis.charts.field_label_neutral_count"),
    "FeedbackRecords.positiveCount": t("workspace.analysis.charts.field_label_positive_count"),
    "FeedbackRecords.veryPositiveCount": t("workspace.analysis.charts.field_label_very_positive_count"),
    "FeedbackRecords.mixedCount": t("workspace.analysis.charts.field_label_mixed_count"),
    "FeedbackRecords.joyCount": t("workspace.analysis.charts.field_label_joy_count"),
    "FeedbackRecords.angerCount": t("workspace.analysis.charts.field_label_anger_count"),
    "FeedbackRecords.sadnessCount": t("workspace.analysis.charts.field_label_sadness_count"),
    "FeedbackRecords.fearCount": t("workspace.analysis.charts.field_label_fear_count"),
    "FeedbackRecords.surpriseCount": t("workspace.analysis.charts.field_label_surprise_count"),
    "FeedbackRecords.disgustCount": t("workspace.analysis.charts.field_label_disgust_count"),
    [TOPIC_DIMENSION_ID]: t("workspace.analysis.charts.field_label_topic"),
    [SUBTOPIC_DIMENSION_ID]: t("workspace.analysis.charts.field_label_subtopic"),
    [RESPONSE_TOPIC_DIMENSION_ID]: t("workspace.analysis.charts.field_label_response_topic"),
    [RESPONSE_SUBTOPIC_DIMENSION_ID]: t("workspace.analysis.charts.field_label_response_subtopic"),
  };
  return labels[id] ?? getFieldById(id)?.label ?? id;
}

/**
 * Translate a time granularity value.
 */
export function getTranslatedGranularityLabel(granularity: string, t: TFunction): string {
  const labels: Record<string, string> = {
    hour: t("workspace.analysis.charts.granularity_hour"),
    day: t("workspace.analysis.charts.granularity_day"),
    week: t("workspace.analysis.charts.granularity_week"),
    month: t("workspace.analysis.charts.granularity_month"),
    quarter: t("workspace.analysis.charts.granularity_quarter"),
    year: t("workspace.analysis.charts.granularity_year"),
  };
  return labels[granularity] ?? GRANULARITY_LABELS[granularity] ?? granularity;
}

/**
 * Translate a date preset value.
 */
export function getTranslatedDatePresetLabel(value: string, t: TFunction): string {
  const labels: Record<TDateRangePreset, string> = {
    today: t("workspace.analysis.charts.date_preset_today"),
    yesterday: t("workspace.analysis.charts.date_preset_yesterday"),
    "last 24 hours": t("workspace.analysis.charts.date_preset_last_24_hours"),
    "last 7 days": t("workspace.analysis.charts.date_preset_last_7_days"),
    "last 30 days": t("workspace.analysis.charts.date_preset_last_30_days"),
    "last 90 days": t("workspace.analysis.charts.date_preset_last_90_days"),
    "this month": t("workspace.analysis.charts.date_preset_this_month"),
    "last month": t("workspace.analysis.charts.date_preset_last_month"),
    "this quarter": t("workspace.analysis.charts.date_preset_this_quarter"),
    "last quarter": t("workspace.analysis.charts.date_preset_last_quarter"),
    "last 6 months": t("workspace.analysis.charts.date_preset_last_6_months"),
    "this year": t("workspace.analysis.charts.date_preset_this_year"),
    "last year": t("workspace.analysis.charts.date_preset_last_year"),
  };
  return (labels as Record<string, string>)[value] ?? value;
}

/**
 * Format a Cube.js column key for display (e.g. FeedbackRecords.collectedAt.day → "Day").
 * When `t` is provided, returns translated labels.
 */
export function formatCubeColumnHeader(
  key: string,
  t?: TFunction,
  memberLabels?: Record<string, string>
): string {
  // An embedded-data member reads as its key's own name (ENG-6893), which only the server knows.
  const memberLabel = memberLabels?.[key];
  if (memberLabel !== undefined) return memberLabel;
  const granularity = TIME_GRANULARITIES.find((g) => key.endsWith(`.${g}`));
  if (granularity) {
    return t
      ? getTranslatedGranularityLabel(granularity, t)
      : (GRANULARITY_LABELS[granularity] ?? granularity);
  }
  const field = getFieldById(key);
  if (field) {
    return t ? getTranslatedFieldLabel(key, t) : field.label;
  }
  const lastSegment = key.split(".").pop() ?? key;
  return lastSegment
    .replaceAll(/([A-Z])/g, " $1")
    .replace(/^./, (s) => s.toUpperCase())
    .trim();
}
