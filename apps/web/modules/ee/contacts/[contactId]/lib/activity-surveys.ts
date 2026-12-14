import "server-only";
import type { Prisma } from "@formbricks/database/prisma";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getSurveysByIds } from "@/lib/survey/service";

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
