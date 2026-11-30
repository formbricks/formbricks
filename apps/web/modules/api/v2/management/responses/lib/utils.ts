import { Prisma } from "@formbricks/database/prisma";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { andVisibleSurveys, visibleSurveySqlPredicate } from "@/lib/survey/visibility/predicate";
import { buildCommonFilterQuery, pickCommonFilter } from "@/modules/api/v2/management/lib/utils";
import { TGetResponsesFilter } from "@/modules/api/v2/management/responses/types/responses";

export const getResponsesQuery = (
  workspaceIds: string[],
  params?: TGetResponsesFilter,
  visibleSurveyWhere: Prisma.SurveyWhereInput = {}
) => {
  let query: Prisma.ResponseFindManyArgs = {
    where: {
      survey: {
        workspaceId: { in: workspaceIds },
        ...andVisibleSurveys(visibleSurveyWhere),
      },
    },
  };

  if (!params) return query;

  const { surveyId, contactId } = params || {};

  if (surveyId) {
    query = {
      ...query,
      where: {
        ...query.where,
        surveyId,
      },
    };
  }

  if (contactId) {
    query = {
      ...query,
      where: {
        ...query.where,
        contactId,
      },
    };
  }

  const baseFilter = pickCommonFilter(params);

  if (baseFilter) {
    query = buildCommonFilterQuery<Prisma.ResponseFindManyArgs>(query, baseFilter);
  }

  return query;
};

const DATE_COLUMNS = {
  createdAt: Prisma.raw(`r."created_at"`),
  updatedAt: Prisma.raw(`r."updated_at"`),
} as const;

/**
 * The same filter as {@link getResponsesQuery}, as a raw SQL predicate over `"Response" r`, for the
 * count: Prisma cannot cap a count without sorting every match first (see `countResponsesMatching`).
 * Clause for clause the `where` above, and the survey visibility rule comes from the same actor
 * context through its SQL twin. `management-responses-list.integration.test.ts` pins the two together.
 */
export const getResponsesCountWhereSql = (
  workspaceIds: string[],
  params: TGetResponsesFilter,
  access: TSurveyActorContext
): Prisma.Sql => {
  // `IN ()` is a syntax error; Prisma's `in: []` matches nothing, and so does this.
  if (workspaceIds.length === 0) return Prisma.sql`FALSE`;

  const clauses = [
    Prisma.sql`EXISTS (SELECT 1 FROM "Survey" s WHERE s."id" = r."surveyId" AND s."workspaceId" IN (${Prisma.join(workspaceIds)}) AND ${visibleSurveySqlPredicate(access, "s")})`,
  ];

  if (params.surveyId) clauses.push(Prisma.sql`r."surveyId" = ${params.surveyId}`);
  if (params.contactId) clauses.push(Prisma.sql`r."contactId" = ${params.contactId}`);

  const dateColumn = DATE_COLUMNS[params.filterDateField ?? "createdAt"];
  if (params.startDate) clauses.push(Prisma.sql`${dateColumn} >= ${params.startDate}`);
  if (params.endDate) clauses.push(Prisma.sql`${dateColumn} <= ${params.endDate}`);

  return Prisma.join(clauses, " AND ");
};
