import "server-only";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { workspaceRouteWhere } from "./collaborators";
import { type TVisibilityOperationParams, authorizeVisibilityCaller } from "./operations";
import type { TV3SurveyCollaboratorInput } from "./schemas";

/** Enough to recognize a team, a person or an email address in a prompt that can name 100 of them. */
const MAX_LABEL_LENGTH = 80;

/**
 * Text someone else chose, for a prompt a person decides on: one quoted line without control, format or
 * bidirectional characters, so a name can't pass for another entry or for the prompt's own words.
 */
const quoteForPrompt = (text: string): string => {
  const characters = Array.from(text.replace(/[\p{C}\p{Z}]+/gu, " ").trim());
  const shown = characters.slice(0, MAX_LABEL_LENGTH).join("");
  return JSON.stringify(characters.length > MAX_LABEL_LENGTH ? `${shown}…` : shown);
};

/**
 * Who a requested collaborators list names, one line per entry in its order, for the prompt that asks before
 * sharing: an id alone doesn't tell a person who gets access. Open to whoever may change the survey's
 * visibility, and only for teams and people with access to its workspace, the ones the save accepts. Any
 * other id is said to be unknown; the save refuses it.
 */
export async function describeRequestedCollaborators(
  params: TVisibilityOperationParams & Readonly<{ collaborators: ReadonlyArray<TV3SurveyCollaboratorInput> }>
): Promise<{ response: Response } | { response: null; entries: string[] }> {
  const { collaborators, instance, requestId, surveyId } = params;

  try {
    const caller = await authorizeVisibilityCaller(params);
    if (caller.response) return { response: caller.response };
    const { workspaceId } = caller.row;

    const idsOf = (type: TV3SurveyCollaboratorInput["type"]) =>
      collaborators.filter((entry) => entry.type === type).map(({ id }) => id);
    const [teams, members] = await Promise.all([
      prisma.team.findMany({
        where: { id: { in: idsOf("team") }, workspaceTeams: { some: { workspaceId } } },
        select: { id: true, name: true },
      }),
      prisma.membership.findMany({
        where: { userId: { in: idsOf("user") }, ...workspaceRouteWhere(workspaceId) },
        select: { user: { select: { id: true, name: true, email: true } } },
      }),
    ]);
    const labels = new Map<string, string>([
      ...teams.map(({ id, name }): [string, string] => [`team ${id}`, quoteForPrompt(name)]),
      ...members.map(({ user: { id, name, email } }): [string, string] => [
        `user ${id}`,
        `${quoteForPrompt(name)} ${quoteForPrompt(email)}`,
      ]),
    ]);

    return {
      response: null,
      entries: collaborators.map(({ type, id, permission }) => {
        const label = labels.get(`${type} ${id}`) ?? "not found in this workspace";
        return `${type} ${label} (${id}, ${permission})`;
      }),
    };
  } catch (error) {
    return {
      response: mapV3ThrownError(error, {
        instance,
        log: logger.withContext({ requestId, surveyId }),
        operation: "surveys.visibility.describe-collaborators",
        requestId,
      }),
    };
  }
}
