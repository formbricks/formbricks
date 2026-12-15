"use client";

import { useQuery } from "@tanstack/react-query";
import type { TSegmentWithSurveyRefs } from "@formbricks/types/segment";
import { contactQueryKeys } from "../../lib/query-keys";
import { getSegment } from "../lib/api-client";

/**
 * ENG-7539: the segment the edit modal opens for a row of the segment list, read from the app when it
 * opens rather than taken from the page or the row. The page's set can predate a rename, so a save would
 * write back a stale title, and the v3 list row lacks the `hiddenSurveyCount` the editor needs to keep a
 * rule locked. `segment` is the row's survey names under the read's fields, and stays `null` until the
 * read answers: it never falls back to the row.
 */
export const useSegmentToEdit = (workspaceId: string, row: TSegmentWithSurveyRefs | null) => {
  const query = useQuery({
    queryKey: contactQueryKeys.segmentDetail(workspaceId, row?.id ?? ""),
    queryFn: ({ signal }) => getSegment(row?.id ?? "", workspaceId, { signal }),
    enabled: row !== null,
    // Never opened from a cached read: a later rename or rule change must reach the modal.
    gcTime: 0,
  });
  // Only data read since this segment was opened: `gcTime: 0` removes an earlier read on a timer, so a
  // quick reopen could otherwise show it while the new read is on its way.
  const segment: TSegmentWithSurveyRefs | null =
    row && query.isFetchedAfterMount && query.data?.id === row.id ? { ...row, ...query.data } : null;
  // Only a failed first read is an error: a background refetch that fails after the modal opened keeps the
  // draft open rather than discarding unsaved edits.
  return { segment, error: query.isError && query.data === undefined ? query.error : null };
};
