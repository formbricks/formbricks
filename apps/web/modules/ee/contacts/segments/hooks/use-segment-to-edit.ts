"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import type { TSegmentWithSurveyRefs } from "@formbricks/types/segment";
import { contactQueryKeys } from "../../lib/query-keys";
import type { TSegmentPermissions } from "../lib/access";
import { getSegment } from "../lib/api-client";

export type TSegmentToEdit = TSegmentWithSurveyRefs & TSegmentPermissions;

/** Both editors need the current write decision, including surveys omitted from the list. */
export const useSegmentDetail = (workspaceId: string, segmentId?: string) =>
  useQuery({
    queryKey: contactQueryKeys.segmentDetail(workspaceId, segmentId ?? ""),
    queryFn: ({ signal }) => getSegment(segmentId ?? "", workspaceId, { signal }),
    enabled: !!segmentId,
    gcTime: 0,
  });

/**
 * ENG-7539: the segment the edit modal opens for a row of the segment list, read from the app when it
 * opens rather than taken from the page or the row. The page's set can predate a rename, so a save would
 * write back a stale title, and the v3 list row lacks the `hiddenSurveyCount` the editor needs to keep a
 * rule locked. `segment` is the row's survey names under the read's fields, and stays `null` until the
 * read answers: it never falls back to the row.
 *
 * `open` drops any earlier read of the segment first, so the modal opens only from a read that succeeded
 * since; a failed one is `error`. Once open, a failed background refetch keeps the draft rather than
 * discarding unsaved edits.
 */
export const useSegmentToEdit = (workspaceId: string) => {
  const queryClient = useQueryClient();
  const [row, setRow] = useState<TSegmentWithSurveyRefs | null>(null);
  const query = useSegmentDetail(workspaceId, row?.id);

  const open = useCallback(
    (nextRow: TSegmentWithSurveyRefs) => {
      // A second click on the open row keeps its read: removing it would cancel the request, and the
      // unchanged row would start no other.
      if (nextRow.id === row?.id) return;
      queryClient.removeQueries({
        queryKey: contactQueryKeys.segmentDetail(workspaceId, nextRow.id),
        exact: true,
      });
      setRow(nextRow);
    },
    [queryClient, workspaceId, row?.id]
  );
  const close = useCallback(() => setRow(null), []);

  const segment: TSegmentToEdit | null = row && query.data?.id === row.id ? { ...row, ...query.data } : null;
  return {
    segment,
    error: row && query.isError && query.data === undefined ? query.error : null,
    open,
    close,
  };
};
