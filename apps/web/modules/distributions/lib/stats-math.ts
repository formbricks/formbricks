import { type TStatsRange, listStatsDays } from "@/lib/stats-range";
import { SOCIAL_NETWORKS, type TSocialNetwork } from "./social-share";

export type TDistributionCounts = {
  opens: number;
  responses: number;
  completedResponses: number;
  invites: number;
};
export type TDistributionStats = TDistributionCounts & { completionRate: number };

/**
 * The completion rate the Summary page uses: completed responses over opens (displays), as a percentage
 * rounded to two decimals. Null with no opens, where there is no rate. Its denominator is named on screen
 * (PRO-234: a rate is labelled with what it divides by).
 */
export const toCompletionRate = (completedResponses: number, opens: number): number | null =>
  opens > 0 ? Math.round((completedResponses / opens) * 10_000) / 100 : null;

/** A distribution's numbers, the completion rate 0 with no opens. */
export const toDistributionStats = (counts: TDistributionCounts): TDistributionStats => ({
  ...counts,
  completionRate: toCompletionRate(counts.completedResponses, counts.opens) ?? 0,
});

/** The numbers of a distribution nothing has been counted for yet. */
export const EMPTY_DISTRIBUTION_STATS: TDistributionStats = {
  opens: 0,
  responses: 0,
  completedResponses: 0,
  completionRate: 0,
  invites: 0,
};

export type TDistributionRangeStats = {
  opens: number;
  responses: number;
  completedResponses: number;
  completionRate: number | null;
};

export type TDistributionDayStats = TDistributionRangeStats & { date: string };

export type TDistributionTimeSeries = { totals: TDistributionRangeStats; days: TDistributionDayStats[] };

/** What the page's stats call answers: the UTC days read, their numbers, and a Social post's networks. */
export type TDistributionRangeStatsResponse = TStatsRange &
  TDistributionTimeSeries & { networks: TDistributionNetworkStats[] | null };

const withRate = (opens: number, responses: number, completedResponses: number) => ({
  opens,
  responses,
  completedResponses,
  completionRate: toCompletionRate(completedResponses, opens),
});

/**
 * A distribution's numbers over a range of UTC days, for its page: one entry per day, nothing counted
 * being zeros, and the range's totals. Counts on days outside the range are left out.
 */
export const toDistributionTimeSeries = ({
  range,
  opens,
  responses,
}: {
  range: TStatsRange;
  opens: readonly { day: string; count: number }[];
  responses: readonly { day: string; responses: number; completedResponses: number }[];
}): TDistributionTimeSeries => {
  const opensByDay = new Map(opens.map(({ day, count }) => [day, count]));
  const responsesByDay = new Map(responses.map((row) => [row.day, row]));
  const totals = { opens: 0, responses: 0, completedResponses: 0 };

  const days = listStatsDays(range).map((date) => {
    const dayOpens = opensByDay.get(date) ?? 0;
    const dayResponses = responsesByDay.get(date) ?? { responses: 0, completedResponses: 0 };
    totals.opens += dayOpens;
    totals.responses += dayResponses.responses;
    totals.completedResponses += dayResponses.completedResponses;
    return { date, ...withRate(dayOpens, dayResponses.responses, dayResponses.completedResponses) };
  });

  return { totals: withRate(totals.opens, totals.responses, totals.completedResponses), days };
};

/**
 * Each distribution's share of the survey's responses, as a percentage to one decimal. Rounded with the
 * largest remainder method, so the shares of a survey with responses add up to exactly 100: the tenths
 * left after rounding down go to the largest remainders, ties to the earlier distribution.
 */
export const toResponseShares = (responsesById: ReadonlyMap<string, number>): Map<string, number> => {
  const total = [...responsesById.values()].reduce((sum, count) => sum + count, 0);
  if (total === 0) return new Map([...responsesById.keys()].map((id) => [id, 0]));

  const tenths = [...responsesById].map(([id, count]) => {
    const exact = (count * 1000) / total;
    return { id, tenths: Math.floor(exact), remainder: exact - Math.floor(exact) };
  });
  let left = 1000 - tenths.reduce((sum, share) => sum + share.tenths, 0);
  for (const share of [...tenths].sort((a, b) => b.remainder - a.remainder)) {
    if (left === 0) break;
    share.tenths += 1;
    left -= 1;
  }
  return new Map(tenths.map(({ id, tenths: share }) => [id, share / 10]));
};

/** A Social post's network, or null for opens and responses that name none of its networks. */
export type TDistributionNetworkStats = { network: TSocialNetwork | null; opens: number; responses: number };

const isSocialNetwork = (source: string | null): source is TSocialNetwork =>
  source !== null && (SOCIAL_NETWORKS as readonly string[]).includes(source);

/**
 * A Social post's opens and responses per network, every network listed and the untagged ones last. Both
 * name their network in the link's `source` parameter (a display's `source`, a response's `meta.source`);
 * one that names none of the post's networks, such as an open from before displays kept it, is untagged.
 */
export const toNetworkStats = ({
  opens,
  responses,
}: {
  opens: readonly { source: string | null; count: number }[];
  responses: readonly { source: string | null; count: number }[];
}): TDistributionNetworkStats[] => {
  const sum = (rows: readonly { source: string | null; count: number }[], network: TSocialNetwork | null) =>
    rows
      .filter(({ source }) => (network === null ? !isSocialNetwork(source) : source === network))
      .reduce((total, { count }) => total + count, 0);

  return [...SOCIAL_NETWORKS, null].map((network) => ({
    network,
    opens: sum(opens, network),
    responses: sum(responses, network),
  }));
};
