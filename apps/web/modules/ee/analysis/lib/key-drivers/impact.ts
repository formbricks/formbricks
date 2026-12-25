import type { TChartDataRow } from "@/modules/ee/analysis/types/analysis";
import { DRIVER_SCORES, IMPACT_COLUMN, type TKeyDriversQuery } from "./query";

/** The answers to a score in one group of responses. `net` is the answers that raise it less those that lower it. */
type TScoreCounts = { answers: number; net: number };

const toCount = (value: TChartDataRow[string]): number => {
  const count = Number(value ?? 0);
  return Number.isFinite(count) ? count : 0;
};

const scoreOf = ({ answers, net }: TScoreCounts): number | null =>
  answers > 0 ? (net / answers) * 100 : null;

export type TKeyDriversResult = {
  /** One row per Topic with enough answers, strongest negative impact first. */
  rows: Record<string, string | number>[];
  /** The score of every response, and how many answers it is made of. */
  score: number | null;
  answers: number;
  /** Topics with enough answers that every response mentions, so there is nothing to compare them with. */
  mentionedByAll: string[];
};

/**
 * How many points each Topic moves the score (decision D4): the score of all responses less the score of the
 * responses that don't mention it. A Topic with fewer answers than `minimumAnswers` is left out, and so is one
 * every response mentions (`mentionedByAll`), which leaves nothing to compare it with.
 */
export const computeKeyDrivers = ({
  query: { score, dimension },
  totals,
  byTopic,
  minimumAnswers,
}: {
  query: TKeyDriversQuery;
  totals: TChartDataRow | undefined;
  byTopic: readonly TChartDataRow[];
  minimumAnswers: number;
}): TKeyDriversResult => {
  const { answers, positive, negative } = DRIVER_SCORES[score];
  const countsOf = (row: TChartDataRow | undefined): TScoreCounts => ({
    answers: toCount(row?.[answers]),
    net: toCount(row?.[positive]) - (negative ? toCount(row?.[negative]) : 0),
  });

  const all = countsOf(totals);
  const allScore = scoreOf(all);

  // The group of responses without a topic is not a Topic.
  const topics = byTopic.flatMap((row) => {
    const topic = row[dimension];
    const counts = countsOf(row);
    return typeof topic === "string" && topic !== "" && counts.answers >= minimumAnswers
      ? [{ topic, counts }]
      : [];
  });
  const rows = topics.flatMap(({ topic, counts }) => {
    const topicScore = scoreOf(counts);
    const others = scoreOf({ answers: all.answers - counts.answers, net: all.net - counts.net });
    if (allScore === null || topicScore === null || others === null) return [];
    return [{ topic, impact: allScore - others, topicScore, answers: counts.answers }];
  });

  return {
    rows: rows
      .toSorted((a, b) => a.impact - b.impact || a.topic.localeCompare(b.topic))
      .map((row) => ({
        [dimension]: row.topic,
        [IMPACT_COLUMN]: row.impact,
        [score]: row.topicScore,
        [answers]: row.answers,
      })),
    score: allScore,
    answers: all.answers,
    mentionedByAll: topics.filter(({ counts }) => counts.answers === all.answers).map(({ topic }) => topic),
  };
};
