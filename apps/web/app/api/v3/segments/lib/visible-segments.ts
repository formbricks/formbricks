import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { type PrismaSegment, transformPrismaSegment } from "@/modules/ee/contacts/segments/lib/segments";
import { type TV3SegmentResource, collectSegmentFilterSurveyIds, serializeV3Segment } from "../serializers";

/**
 * Which of the survey ids the segments' survey-interaction filters name stay in a response — one query
 * for the whole page, bounded by the filter tree's survey-id cap times the page size. Two kinds stay:
 * - surveys of the linked workspaces the caller can read, that they may see (ENG-3282);
 * - any survey of another workspace on the same directory. A shared segment can name those (decision 24);
 *   the editor shows each as "Survey in another workspace" by id only, and a save keeps what it does not
 *   remove (`restoreHiddenSegmentSurveyIds`). Taking them out here made the editor drop them on save.
 * Everything else (a hidden survey of a readable workspace, another directory's survey) is redacted. A
 * v3 segment write restores exactly what this redacts (`prepareEditedSegmentFilters`, given the same
 * readable workspaces), so a read sent back unchanged loses nothing.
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

/**
 * Segments read with `selectSegmentForWorkspaces(readableWorkspaceIds, visibleSurveyWhere)`, as the
 * caller may see them: their surveys are already scoped by the select, and their filters' survey ids are
 * redacted by {@link resolveVisibleFilterSurveyIds}. One query for any number of segments.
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
  const visibleSurveyIds = await resolveVisibleFilterSurveyIds(
    segments.flatMap((segment) => collectSegmentFilterSurveyIds(segment.filters)),
    readableWorkspaceIds,
    directoryId,
    visibleSurveyWhere
  );
  return segments.map((segment) => serializeV3Segment(segment, visibleSurveyIds));
};
