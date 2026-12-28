import "server-only";
import { prisma } from "@formbricks/database";
import type { TWorkflowInviteSurveyFacts } from "@formbricks/workflows";
import { findNotWorkspaceVisibleSurveyIds } from "@/lib/survey/visibility/outbound";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import { DISTRIBUTIONS_PER_SURVEY_MAX } from "@/modules/distributions/lib/limits";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import { planSurveyInviteEmbeddedData } from "@/modules/survey-invites/lib/embedded-data";
import { type TSurveyInviteSurvey, getSurveyInviteSurvey } from "@/modules/survey-invites/lib/service";

/**
 * Whether an invite can set a field, by the invites module's own rule: removing it (`null`) is refused
 * exactly for a reserved, computed, locked or question-owned field, and is never refused for its value.
 */
const isSettable = (survey: TSurveyInviteSurvey, name: string): boolean =>
  planSurveyInviteEmbeddedData({
    embeddedFields: survey.embeddedFields,
    elementIds: survey.elementIds,
    incoming: { [name]: null },
    path: "embeddedData",
  }).issues.length === 0;

const toFacts = (
  survey: TSurveyInviteSurvey,
  restricted: boolean,
  links: TWorkflowInviteSurveyFacts["links"]
): TWorkflowInviteSurveyFacts => {
  let status: TWorkflowInviteSurveyFacts["status"] = "ok";
  if (survey.type !== "link") status = "not_link";
  else if (survey.archived) status = "archived";
  else if (restricted) status = "restricted";
  return {
    surveyId: survey.id,
    status,
    fields: survey.embeddedFields.map(({ field }) => ({
      name: field.name,
      settable: isSettable(survey, field.name),
    })),
    questionIds: [...survey.elementIds],
    links,
  };
};

/**
 * What the Create invite steps' Enable checks need (`loadCreateInviteChecks`, ENG-7792): each survey of
 * the workspace among `surveyIds` (a missing one is left out), read the way the invites module reads it,
 * its Links, and whether the organization has the contacts licence.
 */
export const loadWorkflowCreateInviteChecks = async ({
  workspaceId,
  surveyIds,
}: {
  workspaceId: string;
  surveyIds: string[];
}): Promise<{ surveys: TWorkflowInviteSurveyFacts[]; isContactsEnabled: boolean }> => {
  const [surveys, restrictedIds, links, isContactsEnabled] = await Promise.all([
    Promise.all(surveyIds.map((surveyId) => getSurveyInviteSurvey(surveyId, workspaceId))),
    findNotWorkspaceVisibleSurveyIds(surveyIds),
    prisma.distribution.findMany({
      where: { surveyId: { in: surveyIds }, workspaceId, type: "link" },
      select: { id: true, surveyId: true, status: true },
      take: surveyIds.length * DISTRIBUTIONS_PER_SURVEY_MAX,
    }),
    getOrganizationIdFromWorkspaceId(workspaceId).then(getIsContactsEnabled),
  ]);
  const restricted = new Set(restrictedIds);
  const linksOf = (surveyId: string) =>
    links.filter((link) => link.surveyId === surveyId).map(({ id, status }) => ({ id, status }));
  return {
    surveys: surveys.flatMap((survey) =>
      survey ? [toFacts(survey, restricted.has(survey.id), linksOf(survey.id))] : []
    ),
    isContactsEnabled,
  };
};
