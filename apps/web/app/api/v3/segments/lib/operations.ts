import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { requireV3ContactDirectoryContents } from "@/app/api/v3/lib/contact-directory-contents";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { problemBadRequest, successListResponse } from "@/app/api/v3/lib/response";
import { type TSortCursor, buildSortCursorPage } from "@/app/api/v3/lib/sort-cursor";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { resolveV3VisibleSurveyWhere } from "@/app/api/v3/surveys/visibility-context";
import {
  selectSegmentForWorkspaces,
  transformPrismaSegment,
} from "@/modules/ee/contacts/segments/lib/segments";
import { collectSegmentFilterSurveyIds, serializeV3Segment } from "../serializers";
import { SEGMENTS_CURSOR_KIND, parseV3SegmentsListQuery } from "./parse-v3-segments-list-query";
import {
  buildV3SegmentsCursorWhere,
  buildV3SegmentsOrderBy,
  buildV3SegmentsWhere,
  segmentSortValue,
} from "./segments-where";

/**
 * Which of the survey ids the page's survey-interaction filters name stay in the response — one query for
 * the whole page, bounded by the filter tree's survey-id cap times the page size. Two kinds stay:
 * - surveys of the linked workspaces the caller can read, that they may see (ENG-3282);
 * - any survey of another workspace on the same directory. A shared segment can name those (decision 24);
 *   the editor shows each as "Survey in another workspace" by id only, and a save keeps what it does not
 *   remove (`restoreHiddenSegmentSurveyIds`). Taking them out here made the editor drop them on save.
 * Everything else (a hidden survey of a readable workspace, another directory's survey) is redacted.
 */
const resolveVisibleFilterSurveyIds = async (
  surveyIds: readonly string[],
  readableWorkspaceIds: readonly string[],
  directoryId: string,
  visibleSurveyWhere: Prisma.SurveyWhereInput
): Promise<Set<string>> => {
  const ids = [...new Set(surveyIds)];
  if (ids.length === 0) return new Set();
  const readable = [...readableWorkspaceIds];
  const surveys = await prisma.survey.findMany({
    where: {
      id: { in: ids },
      OR: [
        { AND: [{ workspaceId: { in: readable } }, visibleSurveyWhere] },
        { workspaceId: { notIn: readable }, workspace: { contactDirectoryId: directoryId } },
      ],
    },
    select: { id: true },
  });
  return new Set(surveys.map((survey) => survey.id));
};

type TListV3SegmentsParams = {
  contactDirectoryId: string;
  searchParams: URLSearchParams;
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
};

/**
 * The cursor's position. A title too long to carry in the token is re-read from the segment it names,
 * scoped to the directory; `null` when that segment is gone, which the list answers with a 400 cursor.
 */
const resolveSegmentsCursor = async (
  cursor: TSortCursor,
  directoryId: string
): Promise<{ value: string; id: string } | null> => {
  if (cursor.value !== null) return { value: cursor.value, id: cursor.id };
  const anchor = await prisma.segment.findFirst({
    where: { id: cursor.id, directoryId },
    select: { title: true },
  });
  return anchor ? { value: anchor.title, id: cursor.id } : null;
};

/**
 * `GET /api/v3/contact-directories/{contactDirectoryId}/segments`: the directory's saved segments,
 * searched, sorted and counted on the server. Read on any workspace linked to the directory.
 */
export async function listV3Segments({
  contactDirectoryId,
  searchParams,
  authentication,
  requestId,
  instance,
}: TListV3SegmentsParams): Promise<Response> {
  const log = logger.withContext({ requestId, contactDirectoryId });

  try {
    const query = parseV3SegmentsListQuery(searchParams, contactDirectoryId);
    if (!query.ok) {
      log.warn({ statusCode: 400, invalidParams: query.invalid_params }, "Validation failed");
      return problemBadRequest(requestId, "Invalid query parameters", {
        invalid_params: query.invalid_params,
        instance,
      });
    }

    const access = await requireV3ContactDirectoryContents(
      authentication,
      contactDirectoryId,
      "read",
      requestId,
      instance
    );
    if (access instanceof Response) return access;
    const directoryId = access.contactDirectoryId;

    // ENG-3282: a segment's survey references are read through the caller's survey-visibility clause,
    // exactly as `getSegments` does for the page — otherwise the list would ship restricted survey
    // names and ids. Fails closed (no survey visible) when the caller cannot be resolved.
    const visibleSurveyWhere = await resolveV3VisibleSurveyWhere(authentication, access.organizationId);

    const where = buildV3SegmentsWhere(directoryId, query.search);
    const cursor = query.cursor ? await resolveSegmentsCursor(query.cursor, directoryId) : undefined;
    if (cursor === null) {
      return problemBadRequest(requestId, "Invalid query parameters", {
        invalid_params: [{ name: "cursor", reason: "The cursor is invalid." }],
        instance,
      });
    }
    const pageWhere = cursor ? { AND: [where, buildV3SegmentsCursorWhere(cursor, query.sortBy)] } : where;

    const [rows, totalCount] = await Promise.all([
      prisma.segment.findMany({
        where: pageWhere,
        orderBy: buildV3SegmentsOrderBy(query.sortBy),
        take: query.limit + 1,
        select: selectSegmentForWorkspaces(access.workspaceIds, visibleSurveyWhere),
      }),
      query.includeTotalCount ? prisma.segment.count({ where }) : Promise.resolve(null),
    ]);

    const { page, nextCursor } = buildSortCursorPage({
      rows,
      limit: query.limit,
      kind: SEGMENTS_CURSOR_KIND,
      sortBy: query.sortBy,
      fp: query.fingerprint,
      sortValue: (row) => segmentSortValue(row, query.sortBy),
    });

    const segments = page.map(transformPrismaSegment);
    const visibleSurveyIds = await resolveVisibleFilterSurveyIds(
      segments.flatMap((segment) => collectSegmentFilterSurveyIds(segment.filters)),
      access.workspaceIds,
      directoryId,
      visibleSurveyWhere
    );

    return successListResponse(
      segments.map((segment) => serializeV3Segment(segment, visibleSurveyIds)),
      { limit: query.limit, nextCursor, totalCount },
      { requestId, cache: "private, no-store" }
    );
  } catch (err) {
    return mapV3ThrownError(err, { log, requestId, instance, operation: "segments.list" });
  }
}
