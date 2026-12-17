import { z } from "zod";
import { computeFilterFingerprint } from "@/app/api/v3/lib/keyset-cursor";
import { readTrimmedQueryParam } from "@/app/api/v3/lib/query-params";
import { type TSortCursor, decodeSortCursor } from "@/app/api/v3/lib/sort-cursor";
import { zPostgresText } from "@/lib/utils/postgres-text";

/**
 * Query parsing for `GET /api/v3/contact-directories/{contactDirectoryId}/segments`. The cursor is
 * decoded here, bound to the sort order and to a fingerprint of the directory and search, so a changed sort or search mid-walk is a 400 naming
 * `cursor` rather than a silently wrong page.
 */

export const V3_SEGMENTS_DEFAULT_LIMIT = 50;
export const V3_SEGMENTS_MAX_LIMIT = 250;
export const SEGMENTS_CURSOR_KIND = "segments";

export const V3_SEGMENT_SORTS = ["title", "-updatedAt", "-createdAt"] as const;
export type TV3SegmentSort = (typeof V3_SEGMENT_SORTS)[number];

const SUPPORTED_QUERY_PARAMS = [
  "limit",
  "cursor",
  "includeTotalCount",
  "filter[title][contains]",
  "sortBy",
] as const;
const SUPPORTED_QUERY_PARAM_SET = new Set<string>(SUPPORTED_QUERY_PARAMS);

export type TV3InvalidParam = { name: string; reason: string };

export type TV3SegmentsListQuery = {
  limit: number;
  cursor: TSortCursor | null;
  includeTotalCount: boolean;
  search?: string;
  sortBy: TV3SegmentSort;
  fingerprint: string;
};

const ZQuery = z.object({
  limit: z.coerce.number().int().min(1).max(V3_SEGMENTS_MAX_LIMIT).default(V3_SEGMENTS_DEFAULT_LIMIT),
  cursor: z.string().min(1).optional(),
  includeTotalCount: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .default(false),
  search: zPostgresText()
    .max(512)
    .optional()
    .transform((value) => (value === undefined || value.trim() === "" ? undefined : value.trim())),
  sortBy: z.enum(V3_SEGMENT_SORTS).default("-updatedAt"),
});

export const computeV3SegmentsFingerprint = (
  contactDirectoryId: string,
  search: string | undefined
): string => computeFilterFingerprint({ contactDirectoryId, search });

/**
 * `contactDirectoryId` is the path's, already validated: it is only bound into the cursor here, never
 * trusted. Authorization reads the directory afresh.
 */
export function parseV3SegmentsListQuery(
  searchParams: URLSearchParams,
  contactDirectoryId: string
): ({ ok: true } & TV3SegmentsListQuery) | { ok: false; invalid_params: TV3InvalidParam[] } {
  const keys = [...new Set(searchParams.keys())];
  const unsupported = keys.filter((key) => !SUPPORTED_QUERY_PARAM_SET.has(key));
  if (unsupported.length > 0) {
    return {
      ok: false,
      invalid_params: unsupported.map((name) => ({
        name,
        reason: `Unsupported query parameter. Use only ${SUPPORTED_QUERY_PARAMS.join(", ")}.`,
      })),
    };
  }

  const repeated = keys.filter((key) => searchParams.getAll(key).length > 1);
  if (repeated.length > 0) {
    return {
      ok: false,
      invalid_params: repeated.map((name) => ({ name, reason: "Must be sent at most once." })),
    };
  }

  const parsed = ZQuery.safeParse({
    limit: searchParams.get("limit") ?? undefined,
    cursor: readTrimmedQueryParam(searchParams, "cursor"),
    includeTotalCount: readTrimmedQueryParam(searchParams, "includeTotalCount"),
    search: searchParams.get("filter[title][contains]") ?? undefined,
    sortBy: readTrimmedQueryParam(searchParams, "sortBy"),
  });

  if (!parsed.success) {
    return {
      ok: false,
      invalid_params: parsed.error.issues.map((issue) => ({
        name: issue.path[0] === "search" ? "filter[title][contains]" : issue.path.join(".") || "query",
        reason: issue.message,
      })),
    };
  }

  const q = parsed.data;
  const fingerprint = computeV3SegmentsFingerprint(contactDirectoryId, q.search);
  let cursor: TSortCursor | null = null;

  if (q.cursor) {
    try {
      cursor = decodeSortCursor(q.cursor, { kind: SEGMENTS_CURSOR_KIND, sortBy: q.sortBy, fp: fingerprint });
      // A timestamp sort's position must be an instant, or the page query would bind an Invalid Date.
      if (q.sortBy !== "title" && !z.iso.datetime().safeParse(cursor.value).success) {
        throw new Error("The cursor is invalid.");
      }
    } catch (error) {
      return {
        ok: false,
        invalid_params: [
          { name: "cursor", reason: error instanceof Error ? error.message : "The cursor is invalid." },
        ],
      };
    }
  }

  return {
    ok: true,
    limit: q.limit,
    cursor,
    includeTotalCount: q.includeTotalCount,
    search: q.search,
    sortBy: q.sortBy,
    fingerprint,
  };
}
