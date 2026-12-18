"use client";

import { useQuery } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { isAuthFailure } from "@/modules/api/lib/v3-client";
import { getEnrichmentStatus } from "../lib/api-client";
import {
  ENRICHMENT_POLL_INTERVAL_MS,
  ENRICHMENT_STALL_POLLS,
  type TEnrichmentStatusResponse,
  totalPendingEnrichments,
} from "../lib/enrichment";
import { enrichmentStatusKeys } from "../lib/query";

type TStallTracker = {
  workspaceId: string;
  /** `dataUpdatedAt` of the last read counted, so a read is counted once however often it is seen. */
  countedAt: number;
  pending: number | null;
  unchangedReads: number;
};

const newTracker = (workspaceId: string): TStallTracker => ({
  workspaceId,
  countedAt: 0,
  pending: null,
  unchangedReads: 0,
});

const isStalledTracker = (tracker: TStallTracker): boolean =>
  tracker.unchangedReads >= ENRICHMENT_STALL_POLLS;

/**
 * Counts consecutive reads whose pending total did not change. `refetchInterval` runs on every query
 * update (a fetch starting, too), so it only counts a read it has not seen yet.
 *
 * A read that arrives once stalled was not asked for by the poll, which has stopped: it came from
 * Refresh, a remount or an invalidation (the CSV import), so it starts the count again.
 */
const trackRead = (tracker: TStallTracker, data: TEnrichmentStatusResponse, dataUpdatedAt: number): void => {
  if (dataUpdatedAt === tracker.countedAt) return;
  tracker.countedAt = dataUpdatedAt;
  const pending = totalPendingEnrichments(data.enrichments);
  if (pending === tracker.pending && !isStalledTracker(tracker)) {
    tracker.unchangedReads += 1;
  } else {
    tracker.pending = pending;
    tracker.unchangedReads = 0;
  }
};

/**
 * Enrichment progress for a workspace's feedback directories — feeds the indicator above the records
 * table. The route is a live query on the Hub, so there is no staleness to work around; it self-polls
 * only while work is outstanding and stops at zero (or when the Hub is unavailable).
 *
 * It also stops once the pending total has not moved for about two minutes (`isStalled`, ENG-8009):
 * a residual that never drains would otherwise keep the poll going in every open tab. `refresh` asks
 * again and restarts the count; so do a remount and the CSV import's invalidation when it brings new
 * pending work.
 */
export const useEnrichmentStatus = ({
  workspaceId,
  enabled = true,
}: Readonly<{ workspaceId: string; enabled?: boolean }>) => {
  // Lives outside the query data, so a refetch can't reset it and Refresh can. Only `refetchInterval`
  // and `refresh` touch it; render reads `isStalled`, which `refetchInterval` keeps in step.
  const tracker = useRef<TStallTracker>(newTracker(workspaceId));
  const [isStalled, setIsStalled] = useState(false);

  const query = useQuery({
    queryKey: enrichmentStatusKeys.status(workspaceId),
    enabled: enabled && workspaceId.length > 0,
    queryFn: ({ signal }) => getEnrichmentStatus({ workspaceId, signal }),
    refetchInterval: (current) => {
      // The last good answer may still show work pending, but a lost session or access won't come back by
      // asking again (ENG-2254). A remount, or the CSV import's invalidation, resumes the poll once it does
      // (this page's client does not refetch on focus).
      if (isAuthFailure(current.state.error)) {
        return false;
      }
      const data = current.state.data;
      if (!data || data.unavailable) {
        setIsStalled(false);
        return false;
      }
      if (tracker.current.workspaceId !== workspaceId) tracker.current = newTracker(workspaceId);
      // Counted before the zero check too, so pending that drains and comes back starts a fresh count.
      trackRead(tracker.current, data, current.state.dataUpdatedAt);
      const stalled = totalPendingEnrichments(data.enrichments) > 0 && isStalledTracker(tracker.current);
      setIsStalled(stalled);
      if (stalled || totalPendingEnrichments(data.enrichments) === 0) {
        return false;
      }
      return ENRICHMENT_POLL_INTERVAL_MS;
    },
  });

  const { refetch } = query;
  const refresh = useCallback(() => {
    setIsStalled(false);
    void refetch();
  }, [refetch]);

  return { ...query, isStalled, refresh };
};
