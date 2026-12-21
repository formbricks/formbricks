export type TDistributionCounts = { opens: number; responses: number; completedResponses: number };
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
