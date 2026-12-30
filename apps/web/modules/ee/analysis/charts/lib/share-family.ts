import type { TChartDataRow } from "@/modules/ee/analysis/types/analysis";

/** The three shares of NPS or CSAT, which together are every answer: 100%. */
export interface TShareFamily {
  id: "nps" | "csat";
  /** In the order they are drawn, best first, each with the count whose label names it without a "%". */
  shares: readonly { measureId: string; nameMeasureId: string }[];
  /** The measure the score is printed as. */
  scoreMeasureId: string;
  /** The score the shares amount to: promoters minus detractors, or the satisfied. */
  getScore: (best: number, middle: number, worst: number) => number;
}

const SHARE_FAMILIES: readonly TShareFamily[] = [
  {
    id: "nps",
    shares: [
      { measureId: "FeedbackRecords.npsPromoterPercent", nameMeasureId: "FeedbackRecords.promoterCount" },
      { measureId: "FeedbackRecords.npsPassivePercent", nameMeasureId: "FeedbackRecords.passiveCount" },
      { measureId: "FeedbackRecords.npsDetractorPercent", nameMeasureId: "FeedbackRecords.detractorCount" },
    ],
    scoreMeasureId: "FeedbackRecords.npsScore",
    getScore: (promoters, _passives, detractors) => promoters - detractors,
  },
  {
    id: "csat",
    shares: [
      {
        measureId: "FeedbackRecords.csatSatisfiedPercent",
        nameMeasureId: "FeedbackRecords.csatSatisfiedCount",
      },
      { measureId: "FeedbackRecords.csatNeutralPercent", nameMeasureId: "FeedbackRecords.csatNeutralCount" },
      {
        measureId: "FeedbackRecords.csatDissatisfiedPercent",
        nameMeasureId: "FeedbackRecords.csatDissatisfiedCount",
      },
    ],
    scoreMeasureId: "FeedbackRecords.csatScore",
    getScore: (satisfied) => satisfied,
  },
];

/** The family these measures are all three shares of, or undefined: two of three do not add up to a whole. */
export const getShareFamily = (measureIds: readonly string[]): TShareFamily | undefined =>
  SHARE_FAMILIES.find(
    ({ shares }) =>
      new Set(measureIds).size === shares.length &&
      shares.every(({ measureId }) => measureIds.includes(measureId))
  );

/** A row's shares, or null when nobody in it answered. */
export const readShares = (row: TChartDataRow, family: TShareFamily): [number, number, number] | null => {
  const shares = family.shares.map(({ measureId }) => row[measureId]);
  if (shares.some((share) => share === null || share === undefined || share === "")) return null;
  const [best, middle, worst] = shares.map(Number);
  return best + middle + worst > 0 ? [best, middle, worst] : null;
};
