import type { TChartQuery } from "@formbricks/types/analysis";
import { RESPONSE_SUBTOPIC_DIMENSION_ID, RESPONSE_TOPIC_DIMENSION_ID } from "../topic-field-definitions";

/**
 * A Key drivers chart (ENG-8565): per Topic or Subtopic, how many points it moves NPS or CSAT. Its stored
 * query is an ordinary chart query with one score and one response-topic field; the minimum number of answers
 * a Topic needs is a display setting (`config.minimumAnswers`).
 */

export const DEFAULT_MINIMUM_ANSWERS = 30;

/** Where a row carries the points its Topic moves the score by, beside the members of the query. */
export const IMPACT_COLUMN = "impact";

export type TDriverFamily = "nps" | "csat";

type TDriverScore = {
  family: TDriverFamily;
  /** The answers the score is made of. The minimum counts these, not comments. */
  answers: string;
  /** The answers that raise the score, and those that lower it. */
  positive: string;
  negative?: string;
};

/** The scores the chart can explain, with the counts it computes them from: Cube's own scores are rounded. */
export const DRIVER_SCORES: Readonly<Record<string, TDriverScore>> = {
  "FeedbackRecords.npsScore": {
    family: "nps",
    answers: "FeedbackRecords.npsCount",
    positive: "FeedbackRecords.promoterCount",
    negative: "FeedbackRecords.detractorCount",
  },
  "FeedbackRecords.csatScore": {
    family: "csat",
    answers: "FeedbackRecords.csatCount",
    positive: "FeedbackRecords.csatSatisfiedCount",
  },
};

export const DRIVER_SCORE_IDS: readonly string[] = Object.keys(DRIVER_SCORES);
/** A score sits on another record than the comment, so the chart reads the topics of the whole response. */
export const DRIVER_DIMENSION_IDS: readonly string[] = [
  RESPONSE_TOPIC_DIMENSION_ID,
  RESPONSE_SUBTOPIC_DIMENSION_ID,
];

export const DEFAULT_KEY_DRIVERS_QUERY: TChartQuery = {
  measures: [DRIVER_SCORE_IDS[0]],
  dimensions: [RESPONSE_TOPIC_DIMENSION_ID],
};

export type TKeyDriversQuery = { score: string; dimension: string };

/** The one score and the one topic field of a Key drivers query, or null for any other query. */
export const readKeyDriversQuery = (query: TChartQuery): TKeyDriversQuery | null => {
  const [score, ...moreMeasures] = query.measures ?? [];
  const [dimension, ...moreDimensions] = query.dimensions ?? [];
  if (moreMeasures.length > 0 || moreDimensions.length > 0) return null;
  if (!DRIVER_SCORE_IDS.includes(score) || !DRIVER_DIMENSION_IDS.includes(dimension)) return null;
  return { score, dimension };
};
