import type { TSegmentWithSurveyRefs } from "@formbricks/types/segment";
import { parseV3ApiError } from "@/modules/api/lib/v3-client";
import { contactDirectoryContentsPath } from "../../lib/v3-contacts-client";

/** A listed segment: it belongs to its directory, so the API sends no workspaceId (ADR 0096). */
type TV3SegmentItem = Omit<TSegmentWithSurveyRefs, "createdAt" | "updatedAt" | "workspaceId"> & {
  createdAt: string;
  updatedAt: string;
};

export type TSegmentListPage = {
  data: TSegmentWithSurveyRefs[];
  meta: { limit: number; nextCursor: string | null; totalCount: number | null };
};

export const SEGMENT_SORT_VALUES = ["-updatedAt", "-createdAt", "title"] as const;
export const DEFAULT_SEGMENT_SORT = "-updatedAt";

/**
 * A directory's shared segments, read from the workspace the page shows. The in-app segment type keeps a
 * `workspaceId`; it is the viewing workspace, as the list has always reported a shared segment under it.
 */
export const listSegments = async ({
  contactDirectoryId,
  workspaceId,
  limit,
  cursor,
  search,
  sortBy,
  signal,
}: {
  contactDirectoryId: string;
  workspaceId: string;
  limit: number;
  cursor?: string | null;
  search: string;
  sortBy: string;
  signal?: AbortSignal;
}): Promise<TSegmentListPage> => {
  const searchParams = new URLSearchParams({ limit: String(limit), sortBy });
  if (search.trim()) searchParams.set("filter[title][contains]", search.trim());
  // The match count only needs computing for the first page of a search.
  if (cursor) searchParams.set("cursor", cursor);
  else searchParams.set("includeTotalCount", "true");
  const response = await fetch(
    `${contactDirectoryContentsPath(contactDirectoryId, "segments")}?${searchParams.toString()}`,
    {
      method: "GET",
      cache: "no-store",
      signal,
    }
  );
  if (!response.ok) throw await parseV3ApiError(response);
  const body = (await response.json()) as { data: TV3SegmentItem[]; meta: TSegmentListPage["meta"] };
  return {
    data: body.data.map((segment) => ({
      ...segment,
      workspaceId,
      createdAt: new Date(segment.createdAt),
      updatedAt: new Date(segment.updatedAt),
    })),
    meta: body.meta,
  };
};
