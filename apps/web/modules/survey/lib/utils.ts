import "server-only";
import { Prisma } from "@formbricks/database/prisma";
import { TSurvey, TSurveyFilterCriteria } from "@formbricks/types/surveys/types";

export { transformPrismaSurvey } from "@/lib/survey/transform-prisma-survey";

// Status + archived (soft-delete) handling.
// Archived surveys (archivedAt not null) are hidden by default. The "Archived" filter sets
// includeArchived; the server never receives a real "archived" status.
const buildStatusArchivedClauses = (filterCriteria?: TSurveyFilterCriteria): Prisma.SurveyWhereInput[] => {
  const hasStatusFilter = Boolean(filterCriteria?.status?.length);

  if (filterCriteria?.includeArchived) {
    if (hasStatusFilter) {
      // Selected active statuses OR any archived survey (Archived behaves like an extra status).
      return [
        { OR: [{ status: { in: filterCriteria.status }, archivedAt: null }, { archivedAt: { not: null } }] },
      ];
    }
    // Only archived surveys.
    return [{ archivedAt: { not: null } }];
  }

  // Default: exclude archived surveys, optionally narrowing to the selected statuses.
  const clauses: Prisma.SurveyWhereInput[] = [{ archivedAt: null }];
  if (hasStatusFilter) {
    clauses.push({ status: { in: filterCriteria!.status } });
  }
  return clauses;
};

const buildCreatedByClause = (
  createdBy?: TSurveyFilterCriteria["createdBy"]
): Prisma.SurveyWhereInput | null => {
  // Only a single-value createdBy filter maps to a clause ("you" or "others").
  if (createdBy?.value?.length !== 1) {
    return null;
  }

  if (createdBy.value[0] === "you") {
    return { createdBy: createdBy.userId };
  }
  if (createdBy.value[0] === "others") {
    return { OR: [{ createdBy: { not: createdBy.userId } }, { createdBy: null }] };
  }
  return null;
};

/**
 * `singleUse` is a nullable JSON column, so the "not single-use" side has to say NULL out loud:
 * `NOT (singleUse->enabled = true)` is NULL, not true, for a NULL column, a JSON `null` or an object
 * without `enabled`, and would drop exactly the surveys it should keep. The path's `DbNull` covers all
 * three (`singleUse #> '{enabled}' IS NULL`).
 */
const buildSingleUseClause = (singleUse: boolean): Prisma.SurveyWhereInput => {
  const isSingleUse: Prisma.SurveyWhereInput = { singleUse: { path: ["enabled"], equals: true } };
  if (singleUse) return isSingleUse;
  return { OR: [{ singleUse: { path: ["enabled"], equals: Prisma.DbNull } }, { NOT: isSingleUse }] };
};

/** An empty PIN asks for nothing, so it counts as no PIN, as everywhere a survey's `pin` is read. */
const buildPinProtectedClause = (pinProtected: boolean): Prisma.SurveyWhereInput =>
  pinProtected
    ? { AND: [{ pin: { not: null } }, { pin: { not: "" } }] }
    : { OR: [{ pin: null }, { pin: "" }] };

export const buildWhereClause = (filterCriteria?: TSurveyFilterCriteria) => {
  const whereClause: Prisma.SurveyWhereInput["AND"] = [];

  // for name
  if (filterCriteria?.name) {
    whereClause.push({ name: { contains: filterCriteria.name, mode: "insensitive" } });
  }

  whereClause.push(...buildStatusArchivedClauses(filterCriteria));

  // for type
  if (filterCriteria?.type?.length) {
    whereClause.push({ type: { in: filterCriteria.type } });
  }

  // for createdBy
  const createdByClause = buildCreatedByClause(filterCriteria?.createdBy);
  if (createdByClause) {
    whereClause.push(createdByClause);
  }

  if (filterCriteria?.singleUse !== undefined) {
    whereClause.push(buildSingleUseClause(filterCriteria.singleUse));
  }

  if (filterCriteria?.pinProtected !== undefined) {
    whereClause.push(buildPinProtectedClause(filterCriteria.pinProtected));
  }

  return { AND: whereClause };
};

export const buildOrderByClause = (
  sortBy?: TSurveyFilterCriteria["sortBy"]
): Prisma.SurveyOrderByWithRelationInput[] | undefined => {
  const orderMapping: { [key: string]: Prisma.SurveyOrderByWithRelationInput } = {
    name: { name: "asc" },
    createdAt: { createdAt: "desc" },
    updatedAt: { updatedAt: "desc" },
  };

  return sortBy ? [orderMapping[sortBy] || { updatedAt: "desc" }] : undefined;
};

export const anySurveyHasFilters = (surveys: TSurvey[]): boolean => {
  return surveys.some((survey) => {
    if ("segment" in survey && survey.segment) {
      return survey.segment.filters && survey.segment.filters.length > 0;
    }
    return false;
  });
};
