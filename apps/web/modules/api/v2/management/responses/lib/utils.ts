import { Prisma } from "@formbricks/database/prisma";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import {
  andVisibleSurveys,
  buildVisibleSurveyWhere,
  visibleSurveySqlPredicate,
} from "@/lib/survey/visibility/predicate";
import { buildCommonFilterQuery, pickCommonFilter } from "@/modules/api/v2/management/lib/utils";
import { TGetResponsesFilter } from "@/modules/api/v2/management/responses/types/responses";

export const getResponsesQuery = (
  workspaceIds: string[],
  params: TGetResponsesFilter | undefined,
  /** ENG-3282: who is reading. Required, like the count's, so the page and the count share one rule. */
  access: TSurveyActorContext
) => {
  let query: Prisma.ResponseFindManyArgs = {
    where: {
      survey: {
        workspaceId: { in: workspaceIds },
        ...andVisibleSurveys(buildVisibleSurveyWhere(access)),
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

/** The column a date range filters on. Throws on anything else rather than binding it as a value. */
const dateColumn = (field: TGetResponsesFilter["filterDateField"]): Prisma.Sql => {
  const name = field ?? "createdAt";
  switch (name) {
    case "createdAt":
      return Prisma.raw(`r."created_at"`);
    case "updatedAt":
      return Prisma.raw(`r."updated_at"`);
    default: {
      // A new enum value fails typecheck here instead of a 500 on every request that sends it.
      const unknown: never = name;
      throw new Error(`Unknown filterDateField: ${String(unknown)}`);
    }
  }
};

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

  const column = dateColumn(params.filterDateField);
  if (params.startDate) clauses.push(Prisma.sql`${column} >= ${params.startDate}`);
  if (params.endDate) clauses.push(Prisma.sql`${column} <= ${params.endDate}`);

  return Prisma.join(clauses, " AND ");
};
