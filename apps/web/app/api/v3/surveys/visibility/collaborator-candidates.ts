import "server-only";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { successResponse } from "@/app/api/v3/lib/response";
import { escapeLikePattern } from "@/lib/utils/like-pattern";
import {
  type TSurveyCollaboratorSubject,
  getUserSubjectSelect,
  teamSubjectSelect,
  toTeamSubject,
  toUserSubject,
} from "./collaborators";
import { type TVisibilityOperationParams, authorizeVisibilityCaller } from "./operations";
import type { TV3SurveyCollaboratorCandidatesQuery } from "./schemas";

/** A person says whether they own the survey: the owner is listed, but can't be added. */
type TSurveyCollaboratorCandidate =
  | Extract<TSurveyCollaboratorSubject, { type: "team" }>
  | (Extract<TSurveyCollaboratorSubject, { type: "user" }> & Readonly<{ isSurveyOwner: boolean }>);

/**
 * `GET /api/v3/surveys/{surveyId}/collaborator-candidates` (ENG-8432): the teams with access to the survey's
 * workspace, and the active members on one of them. Organization owners and managers see every survey
 * already, so they are not listed. Open to whoever may change the survey's visibility, like the list itself.
 *
 * `limit` bounds each kind on its own, so a workspace with many teams doesn't push its people out.
 */
export async function listV3SurveyCollaboratorCandidates(
  params: TVisibilityOperationParams & Readonly<{ query: TV3SurveyCollaboratorCandidatesQuery }>
): Promise<Response> {
  const { instance, query, requestId, surveyId } = params;
  const log = logger.withContext({ requestId, surveyId });

  try {
    const caller = await authorizeVisibilityCaller(params);
    if (caller.response) return caller.response;
    const { organizationId, row } = caller;
    const { workspaceId } = row;

    const search = query["filter[name][contains]"];
    const matches = search ? { contains: escapeLikePattern(search), mode: "insensitive" as const } : null;
    // One row past the limit says whether more match, without counting them.
    const take = query.limit + 1;
    const [teams, users] = await Promise.all([
      prisma.workspaceTeam.findMany({
        where: { workspaceId, ...(matches && { team: { name: matches } }) },
        select: teamSubjectSelect,
        orderBy: [{ team: { name: "asc" } }, { teamId: "asc" }],
        take,
      }),
      prisma.user.findMany({
        where: {
          isActive: true,
          memberships: { some: { organizationId, role: "member" } },
          teamUsers: { some: { team: { workspaceTeams: { some: { workspaceId } } } } },
          ...(matches && { OR: [{ name: matches }, { email: matches }] }),
        },
        select: getUserSubjectSelect(workspaceId, organizationId),
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take,
      }),
    ]);

    const candidates: TSurveyCollaboratorCandidate[] = [
      ...teams.slice(0, query.limit).map(toTeamSubject),
      ...users
        .slice(0, query.limit)
        .map((user) => ({ ...toUserSubject(user), isSurveyOwner: user.id === row.ownerId })),
    ];
    return successResponse(candidates, {
      requestId,
      cache: "private, no-store",
      extensions: {
        meta: { limit: query.limit, truncated: teams.length > query.limit || users.length > query.limit },
      },
    });
  } catch (error) {
    return mapV3ThrownError(error, {
      instance,
      log,
      operation: "surveys.collaborator-candidates.list",
      requestId,
    });
  }
}
