import type { TSegment, TSegmentCreateInput } from "@formbricks/types/segment";
import type { TSurvey } from "@formbricks/types/surveys/types";

/**
 * The segment a save sends for `survey`. A `temp` segment on an app survey is created first as the
 * survey's private segment, so its filters are stored with it; sending `null` instead would have the
 * server create an empty one and drop them (an undo can restore such a segment). A `temp` segment
 * without filters, or one the create refuses, goes out as `null`, since a segment needs a filter.
 */
export const resolveSegmentToSave = async (
  survey: Pick<TSurvey, "id" | "type" | "workspaceId" | "segment">,
  create: (input: TSegmentCreateInput) => Promise<TSegment>
): Promise<TSegment | null> => {
  const { segment } = survey;
  if (segment?.id !== "temp") return segment;
  if (survey.type !== "app" || segment.filters.length === 0) return null;

  try {
    return await create({
      workspaceId: survey.workspaceId,
      filters: segment.filters,
      isPrivate: true,
      surveyId: survey.id,
      title: survey.id,
    });
  } catch {
    return null;
  }
};
