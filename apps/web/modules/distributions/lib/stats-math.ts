export type TDistributionCounts = {
  opens: number;
  responses: number;
  completedResponses: number;
  invites: number;
};
export type TDistributionStats = TDistributionCounts & { completionRate: number };

/**
 * A distribution's numbers, with the completion rate the Summary page uses: completed responses over
 * displays, as a percentage rounded to two decimals, and 0 with no displays.
 */
export const toDistributionStats = (counts: TDistributionCounts): TDistributionStats => ({
  ...counts,
  completionRate:
    counts.opens > 0 ? Math.round((counts.completedResponses / counts.opens) * 10_000) / 100 : 0,
});

/** The numbers of a distribution nothing has been counted for yet. */
export const EMPTY_DISTRIBUTION_STATS: TDistributionStats = {
  opens: 0,
  responses: 0,
  completedResponses: 0,
  completionRate: 0,
  invites: 0,
};
