import "server-only";
import type { Prisma } from "@formbricks/database/prisma";
import {
  type PrismaSegment,
  getVisibleFilterSurveyIds,
  transformPrismaSegment,
} from "@/modules/ee/contacts/segments/lib/segments";
import { type TV3SegmentResource, collectSegmentFilterSurveyIds, serializeV3Segment } from "../serializers";

/**
 * Segments read with `selectSegmentForWorkspaces(readableWorkspaceIds, visibleSurveyWhere)`, as the
 * caller may see them: their surveys are already scoped by the select, and their filters' survey ids are
 * redacted to those `getVisibleFilterSurveyIds` keeps — the readable workspaces' surveys the caller may
 * see (ENG-3282), and any survey of another workspace on the directory the caller may see (decision 24,
 * ENG-7539: a Restricted one there is hidden too, and an API key sees none). A v3 segment write
 * restores exactly what this redacts (`prepareEditedSegmentFilters`, given the same readable workspaces),
 * so a read sent back unchanged loses nothing. One query for any number of segments.
 */
export const serializeV3SegmentsForReader = async (
  rows: readonly PrismaSegment[],
  {
    readableWorkspaceIds,
    directoryId,
    visibleSurveyWhere,
  }: {
    readableWorkspaceIds: readonly string[];
    directoryId: string;
    visibleSurveyWhere: Prisma.SurveyWhereInput;
  }
): Promise<TV3SegmentResource[]> => {
  const segments = rows.map(transformPrismaSegment);
  const visibleSurveyIds = await getVisibleFilterSurveyIds(
    segments.flatMap((segment) => collectSegmentFilterSurveyIds(segment.filters)),
    { workspaceIds: readableWorkspaceIds, directoryId, visibleSurveyWhere }
  );
  return segments.map((segment) => serializeV3Segment(segment, visibleSurveyIds));
};
