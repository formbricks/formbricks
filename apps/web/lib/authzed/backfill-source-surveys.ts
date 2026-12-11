import "server-only";
import { prisma } from "@formbricks/database";
import { surveyProjectionSelect } from "./backfill-source-targets";
import { type TAuthzedSurveySource } from "./backfill-source-types";
import { AUTHZED_BACKFILL_SURVEY_PAGE_SIZE } from "./constants";
import { expectedSurveyRelationships } from "./survey-relationships";

/** One keyset page of survey IDs for the `survey` scope. Keyset for the same reasons as organizations. */
export const readSurveyIdPage = async (
  page: Readonly<{ afterSurveyId?: string; limit?: number }> = {}
): Promise<ReadonlyArray<string>> => {
  const surveys = await prisma.survey.findMany({
    where: page.afterSurveyId ? { id: { gt: page.afterSurveyId } } : undefined,
    select: { id: true },
    orderBy: { id: "asc" },
    take: page.limit ?? AUTHZED_BACKFILL_SURVEY_PAGE_SIZE,
  });

  return surveys.map(({ id }) => id);
};

export const readSurveySource = async (surveyIds: ReadonlyArray<string>): Promise<TAuthzedSurveySource> => {
  const rows =
    surveyIds.length === 0
      ? []
      : await prisma.survey.findMany({
          where: { id: { in: [...surveyIds] } },
          select: surveyProjectionSelect,
          orderBy: { id: "asc" },
        });

  return {
    expectedRelationships: rows.flatMap(expectedSurveyRelationships),
    surveyIds: rows.map(({ id }) => id),
  };
};
