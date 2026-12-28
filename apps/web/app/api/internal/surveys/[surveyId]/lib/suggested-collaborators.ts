import "server-only";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { successResponse } from "@/app/api/v3/lib/response";
import {
  type TSurveyCollaboratorSubject,
  teamSubjectSelect,
  toTeamSubject,
} from "@/app/api/v3/surveys/visibility/collaborators";
import {
  type TVisibilityOperationParams,
  authorizeVisibilityCaller,
} from "@/app/api/v3/surveys/visibility/operations";
import { MAX_SURVEY_COLLABORATORS } from "@/modules/survey/visibility/lib/constants";

/**
 * The survey owner's own teams with access to the workspace, when they activate their Restricted draft and
 * it has no collaborators yet. Empty otherwise: a list someone already made is theirs to keep, and an
 * organization owner or manager activating another person's draft doesn't decide who that person works with.
 */
export const listSuggestedSurveyCollaborators = async (
  params: TVisibilityOperationParams
): Promise<Response> => {
  const { instance, requestId, surveyId } = params;
  const log = logger.withContext({ requestId, surveyId });

  try {
    const caller = await authorizeVisibilityCaller(params);
    if (caller.response) return caller.response;
    const { row, userId } = caller;

    const ownDraft = await prisma.survey.findFirst({
      where: {
        id: row.id,
        ownerId: userId,
        status: "draft",
        teamCollaborators: { none: {} },
        userCollaborators: { none: {} },
      },
      select: { id: true },
    });
    const teams = ownDraft
      ? await prisma.workspaceTeam.findMany({
          where: { workspaceId: row.workspaceId, team: { teamUsers: { some: { userId } } } },
          select: teamSubjectSelect,
          orderBy: [{ team: { name: "asc" } }, { teamId: "asc" }],
          take: MAX_SURVEY_COLLABORATORS,
        })
      : [];

    const suggestions: TSurveyCollaboratorSubject[] = teams.map(toTeamSubject);
    return successResponse(suggestions, { requestId, cache: "private, no-store" });
  } catch (error) {
    return mapV3ThrownError(error, {
      instance,
      log,
      operation: "surveys.suggested-collaborators.list",
      requestId,
    });
  }
};
