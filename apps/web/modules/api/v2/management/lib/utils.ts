import { Prisma } from "@formbricks/database/prisma";
import { TGetFilter } from "@/modules/api/v2/types/api-filter";

export function pickCommonFilter<T extends TGetFilter>(params: T) {
  const { limit, skip, sortBy, order, startDate, endDate, filterDateField } = params;
  return { limit, skip, sortBy, order, startDate, endDate, filterDateField };
}

type HasFindMany =
  | Prisma.WebhookFindManyArgs
  | Prisma.ResponseFindManyArgs
  | Prisma.TeamFindManyArgs
  | Prisma.WorkspaceTeamFindManyArgs
  | Prisma.UserFindManyArgs
  | Prisma.ContactAttributeKeyFindManyArgs
  | Prisma.ChartFindManyArgs
  | Prisma.DashboardFindManyArgs;

/**
 * Applies the shared v2 list parameters to a `findMany`. The sort ends with `tieBreakers`, the model's
 * unique key, in the same direction: offset pages over rows that share a timestamp (a CSV import, a bulk
 * create) are otherwise unordered, so a row can repeat on one page and never appear on another.
 */
export function buildCommonFilterQuery<T extends HasFindMany>(
  query: T,
  params: TGetFilter,
  tieBreakers: readonly string[] = ["id"]
): T {
  const { limit, skip, sortBy, order, startDate, endDate, filterDateField = "createdAt" } = params || {};

  let filteredQuery = {
    ...query,
  };

  const dateField = filterDateField;

  if (startDate) {
    filteredQuery = {
      ...filteredQuery,
      where: {
        ...filteredQuery.where,
        [dateField]: {
          ...(filteredQuery.where?.[dateField] as Prisma.DateTimeFilter),
          gte: startDate,
        },
      },
    };
  }

  if (endDate) {
    filteredQuery = {
      ...filteredQuery,
      where: {
        ...filteredQuery.where,
        [dateField]: {
          ...(filteredQuery.where?.[dateField] as Prisma.DateTimeFilter),
          lte: endDate,
        },
      },
    };
  }

  if (sortBy) {
    filteredQuery = {
      ...filteredQuery,
      orderBy: [{ [sortBy]: order }, ...tieBreakers.map((field) => ({ [field]: order }))],
    };
  }

  if (limit) {
    filteredQuery = { ...filteredQuery, take: limit };
  }

  if (skip) {
    filteredQuery = { ...filteredQuery, skip };
  }

  return filteredQuery;
}
