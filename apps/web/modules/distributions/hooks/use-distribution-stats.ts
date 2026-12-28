"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { type TStatsRangeSelection, resolveStatsRangeSelection } from "@/lib/stats-range";
import {
  distributionKeys,
  getDistributionRangeStats,
  getDistributionResponseShares,
} from "../lib/api-client";

/**
 * A distribution's numbers for the range its page picked. "Today" is read on load and when a range is
 * picked, so a rolling preset follows the UTC day. A new range keeps the last numbers on screen until its
 * own arrive.
 */
export const useDistributionRangeStats = ({
  surveyId,
  distributionId,
}: {
  surveyId: string;
  distributionId: string;
}) => {
  const [selection, setSelection] = useState<TStatsRangeSelection>({ preset: "last 30 days" });
  const [now, setNow] = useState(() => new Date());
  const range = useMemo(() => resolveStatsRangeSelection(selection, now), [selection, now]);
  const stats = useQuery({
    queryKey: distributionKeys.stats(surveyId, distributionId, range),
    queryFn: ({ signal }) => getDistributionRangeStats({ surveyId, distributionId, range, signal }),
    placeholderData: keepPreviousData,
  });

  const select = (next: TStatsRangeSelection) => {
    setNow(new Date());
    setSelection(next);
  };

  return { stats, selection, range, now, select };
};

/** Each distribution's share of the survey's responses, by distribution ID. */
export const useDistributionResponseShares = (surveyId: string) => {
  const query = useQuery({
    queryKey: distributionKeys.responseShares(surveyId),
    queryFn: ({ signal }) => getDistributionResponseShares({ surveyId, signal }),
  });
  const shares = useMemo(
    () => new Map((query.data ?? []).map(({ distributionId, share }) => [distributionId, share])),
    [query.data]
  );
  return { ...query, shares };
};
