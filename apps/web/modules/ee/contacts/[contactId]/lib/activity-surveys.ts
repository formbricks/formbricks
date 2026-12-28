import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getSurveysByIds } from "@/lib/survey/service";
import { andVisibleSurveys } from "@/lib/survey/visibility/predicate";

type TSurveyReference = Readonly<{ surveyId: string }>;

/**
 * ENG-7961: the surveys a contact's activity timeline shows, loaded by the ids its responses and displays
 * reference, each once. Never the workspace's whole survey list; nothing is queried without activity.
 */
export const getContactActivitySurveys = async (
  workspaceId: string,
  responses: ReadonlyArray<TSurveyReference>,
  displays: ReadonlyArray<TSurveyReference>,
  visibleSurveyWhere: Prisma.SurveyWhereInput
): Promise<TSurvey[]> => {
  const surveyIds = [...new Set([...responses, ...displays].map(({ surveyId }) => surveyId))];

  return getSurveysByIds(workspaceId, surveyIds, visibleSurveyWhere);
};

/** Of the surveys the responses belong to, the ones `writableSurveyWhere` admits. */
export const getWritableActivitySurveyIds = async (
  workspaceId: string,
  responses: ReadonlyArray<TSurveyReference>,
  writableSurveyWhere: Prisma.SurveyWhereInput
): Promise<string[]> => {
  const surveyIds = [...new Set(responses.map(({ surveyId }) => surveyId))];
  if (surveyIds.length === 0) return [];

  const surveys = await prisma.survey.findMany({
    where: { id: { in: surveyIds }, workspaceId, ...andVisibleSurveys(writableSurveyWhere) },
    select: { id: true },
  });
  return surveys.map(({ id }) => id);
};
