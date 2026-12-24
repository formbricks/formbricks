import "server-only";
import { prisma } from "@formbricks/database";
import { isSurveyVisibilityReady } from "@/lib/authzed/scope-readiness";

/**
 * Of `userIds`, who collaborates on each of `surveyIds`, by name or through a team: the per-person form of
 * `collaboratorSurveyWhere`, for a caller that decides many people at once. A survey with a visibility
 * change pending is left out, since its collaborators are locked out until the graph holds the change, and
 * so is every survey while graph readiness is cleared.
 */
export const findCollaboratorIdsBySurvey = async (
  surveyIds: ReadonlyArray<string>,
  userIds: ReadonlyArray<string>
): Promise<ReadonlyMap<string, ReadonlySet<string>>> => {
  if (surveyIds.length === 0 || userIds.length === 0) return new Map();
  if (!(await isSurveyVisibilityReady())) return new Map();

  const ofUsers = { where: { userId: { in: [...userIds] } }, select: { userId: true } };
  const surveys = await prisma.survey.findMany({
    where: { id: { in: [...surveyIds] }, visibilityPending: false },
    select: {
      id: true,
      userCollaborators: ofUsers,
      teamCollaborators: {
        select: { workspaceTeam: { select: { team: { select: { teamUsers: ofUsers } } } } },
      },
    },
  });
  return new Map(
    surveys.map(({ id, userCollaborators, teamCollaborators }) => [
      id,
      new Set(
        [
          ...userCollaborators,
          ...teamCollaborators.flatMap(({ workspaceTeam }) => workspaceTeam.team.teamUsers),
        ].map(({ userId }) => userId)
      ),
    ])
  );
};
