import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { err, ok } from "@formbricks/types/error-handlers";
import {
  DATE_OPERATORS,
  TBaseFilters,
  TDateOperator,
  TRelativeDateValue,
  TSegmentAttributeFilter,
  TSegmentDeviceFilter,
  TSegmentFilter,
  TSegmentFilterValue,
  TSegmentPersonFilter,
  TSegmentSegmentFilter,
  TSegmentSurveyInteractionFilter,
  ZRelativeDateValue,
} from "@formbricks/types/segment";
import { effectivelyWorkspaceVisibleWhere } from "@/lib/survey/visibility/predicate";
import { whereDirectoryAttributeKey } from "@/modules/ee/contacts/lib/attribute-key-scope";
import { isResourceFilter } from "@/modules/ee/contacts/segments/lib/utils";
import { endOfDay, startOfDay, subtractTimeUnit } from "../date-utils";
import { isSegmentVisibleToWorkspace } from "../segment-scope";
import { getSegment } from "../segments";
import { SURVEY_INTERACTION_SEMANTICS, getSurveyInteractionWindowStart } from "./survey-interaction";

// SQL operator mapping for number filters
const SQL_OPERATORS: Record<string, string> = {
  greaterThan: ">",
  greaterEqual: ">=",
  lessThan: "<",
  lessEqual: "<=",
};

// Regex pattern for validating numeric strings in SQL
const NUMBER_PATTERN_SQL = String.raw`^-?[0-9]+(\.[0-9]+)?$`;

// Type for the result of the segment filter to prisma query generation
export type SegmentFilterQueryResult = {
  whereClause: Prisma.ContactWhereInput;
};

const valueIsRelativeDateValue = (value: TSegmentFilterValue): value is TRelativeDateValue => {
  return ZRelativeDateValue.safeParse(value).success;
};

/**
 * Builds a Prisma where clause for date attribute filters.
 * Uses an OR fallback to handle both migrated rows (valueDate populated)
 * and un-migrated rows (valueDate NULL, value contains ISO string).
 * ISO 8601 strings sort lexicographically correctly, so string gt/lt works.
 */
const buildDateAttributeFilterWhereClause = (
  filter: TSegmentAttributeFilter,
  directoryId: string
): Prisma.ContactWhereInput => {
  const { root, qualifier, value } = filter;
  const { contactAttributeKey } = root;
  const { operator } = qualifier as { operator: TDateOperator };
  const now = new Date();

  let dateCondition: Prisma.DateTimeNullableFilter = {};
  let stringDateCondition: Prisma.StringFilter = {};

  switch (operator) {
    case "isOlderThan": {
      if (valueIsRelativeDateValue(value)) {
        const threshold = subtractTimeUnit(now, value.amount, value.unit);
        dateCondition = { lt: threshold };
        stringDateCondition = { lt: threshold.toISOString() };
      }
      break;
    }
    case "isNewerThan": {
      if (valueIsRelativeDateValue(value)) {
        const threshold = subtractTimeUnit(now, value.amount, value.unit);
        dateCondition = { gte: threshold };
        stringDateCondition = { gte: threshold.toISOString() };
      }
      break;
    }
    case "isBefore":
      if (typeof value === "string") {
        dateCondition = { lt: new Date(value) };
        stringDateCondition = { lt: new Date(value).toISOString() };
      }
      break;
    case "isAfter":
      if (typeof value === "string") {
        dateCondition = { gt: new Date(value) };
        stringDateCondition = { gt: new Date(value).toISOString() };
      }
      break;
    case "isBetween":
      if (Array.isArray(value) && value.length === 2) {
        dateCondition = { gte: new Date(value[0]), lte: new Date(value[1]) };
        stringDateCondition = {
          gte: new Date(value[0]).toISOString(),
          lte: new Date(value[1]).toISOString(),
        };
      }
      break;
    case "isSameDay": {
      if (typeof value === "string") {
        const dayStart = startOfDay(new Date(value));
        const dayEnd = endOfDay(new Date(value));
        dateCondition = { gte: dayStart, lte: dayEnd };
        stringDateCondition = { gte: dayStart.toISOString(), lte: dayEnd.toISOString() };
      }
      break;
    }
  }

  return {
    attributes: {
      some: {
        attributeKey: { ...whereDirectoryAttributeKey(directoryId, contactAttributeKey), dataType: "date" },
        OR: [{ valueDate: dateCondition }, { valueDate: null, value: stringDateCondition }],
      },
    },
  };
};

/**
 * Builds a Prisma where clause for number attribute filters.
 * Uses a clean Prisma query when all rows have valueNumber populated (post-backfill).
 * Falls back to a raw SQL subquery for un-migrated rows (valueNumber NULL, value contains numeric string).
 *
 * TODO: After the backfill script has been run and all valueNumber columns are populated,
 * remove the un-migrated fallback path entirely.
 */
const buildNumberAttributeFilterWhereClause = async (
  filter: TSegmentAttributeFilter,
  directoryId: string
): Promise<Prisma.ContactWhereInput> => {
  const { root, qualifier, value } = filter;
  const { contactAttributeKey } = root;
  const { operator } = qualifier;

  const numericValue = typeof value === "number" ? value : Number(value);

  let valueNumberCondition: Prisma.FloatNullableFilter;

  switch (operator) {
    case "greaterThan":
      valueNumberCondition = { gt: numericValue };
      break;
    case "greaterEqual":
      valueNumberCondition = { gte: numericValue };
      break;
    case "lessThan":
      valueNumberCondition = { lt: numericValue };
      break;
    case "lessEqual":
      valueNumberCondition = { lte: numericValue };
      break;
    default:
      return {};
  }

  const migratedFilter: Prisma.ContactWhereInput = {
    attributes: {
      some: {
        attributeKey: whereDirectoryAttributeKey(directoryId, contactAttributeKey),
        valueNumber: valueNumberCondition,
      },
    },
  };

  const hasUnmigratedRows = await prisma.contactAttribute.findFirst({
    where: {
      attributeKey: { ...whereDirectoryAttributeKey(directoryId, contactAttributeKey), dataType: "number" },
      valueNumber: null,
    },
    select: { id: true },
  });

  if (!hasUnmigratedRows) {
    return migratedFilter;
  }

  const sqlOp = SQL_OPERATORS[operator];
  const unmigratedMatchingIds = await prisma.$queryRawUnsafe<{ contactId: string }[]>(
    `
    SELECT DISTINCT ca."contactId"
    FROM "ContactAttribute" ca
    JOIN "ContactAttributeKey" cak ON ca."attributeKeyId" = cak.id
    WHERE cak.key = $1
    AND cak."directoryId" = $4
    AND cak."dataType" = 'number'
    AND ca."valueNumber" IS NULL
    AND ca.value ~ $3
    AND ca.value::double precision ${sqlOp} $2
    `,
    contactAttributeKey,
    numericValue,
    NUMBER_PATTERN_SQL,
    directoryId
  );

  if (unmigratedMatchingIds.length === 0) {
    return migratedFilter;
  }

  const contactIds = unmigratedMatchingIds.map((r) => r.contactId);

  return {
    OR: [migratedFilter, { id: { in: contactIds } }],
  };
};

/**
 * Builds a Prisma where clause from a segment attribute filter
 */
const buildAttributeFilterWhereClause = async (
  filter: TSegmentAttributeFilter,
  directoryId: string
): Promise<Prisma.ContactWhereInput> => {
  const { root, qualifier, value } = filter;
  const { contactAttributeKey } = root;
  const { operator } = qualifier;

  // This base query checks if the contact has an attribute with the specified key
  const baseQuery = {
    attributes: {
      some: {
        attributeKey: whereDirectoryAttributeKey(directoryId, contactAttributeKey),
      },
    },
  };

  // Handle special operators that don't require a value
  if (operator === "isSet") {
    return baseQuery;
  }

  if (operator === "isNotSet") {
    return {
      NOT: baseQuery,
    };
  }

  // For all other operators, we need to check the attribute value
  const valueQuery = {
    attributes: {
      some: {
        attributeKey: whereDirectoryAttributeKey(directoryId, contactAttributeKey),
        value: {},
      },
    },
  } satisfies Prisma.ContactWhereInput;

  // Handle date operators
  if (DATE_OPERATORS.includes(operator as TDateOperator)) {
    return buildDateAttributeFilterWhereClause(filter, directoryId);
  }

  // Handle number operators
  if (["greaterThan", "greaterEqual", "lessThan", "lessEqual"].includes(operator)) {
    return await buildNumberAttributeFilterWhereClause(filter, directoryId);
  }

  // For string operators, ensure value is a primitive (not an object or array)
  // This handles cases where value might be { amount, unit } or [start, end] from date/range filters
  const stringValue = typeof value === "object" ? JSON.stringify(value) : String(value);

  // Apply the appropriate operator to the attribute value
  switch (operator) {
    case "equals":
      valueQuery.attributes.some.value = { equals: stringValue, mode: "insensitive" };
      break;
    case "notEquals":
      valueQuery.attributes.some.value = { not: stringValue, mode: "insensitive" };
      break;
    case "contains":
      valueQuery.attributes.some.value = { contains: stringValue, mode: "insensitive" };
      break;
    case "doesNotContain":
      valueQuery.attributes.some.value = { not: { contains: stringValue }, mode: "insensitive" };
      break;
    case "startsWith":
      valueQuery.attributes.some.value = { startsWith: stringValue, mode: "insensitive" };
      break;
    case "endsWith":
      valueQuery.attributes.some.value = { endsWith: stringValue, mode: "insensitive" };
      break;
    default:
      valueQuery.attributes.some.value = stringValue;
  }

  return valueQuery;
};

/**
 * Builds a Prisma where clause from a person filter
 */
const buildPersonFilterWhereClause = async (
  filter: TSegmentPersonFilter,
  directoryId: string
): Promise<Prisma.ContactWhereInput> => {
  const { personIdentifier } = filter.root;

  if (personIdentifier === "userId") {
    const personFilter: TSegmentAttributeFilter = {
      ...filter,
      root: {
        type: "attribute",
        contactAttributeKey: personIdentifier,
      },
    };
    return await buildAttributeFilterWhereClause(personFilter, directoryId);
  }

  return {};
};

/**
 * Builds a Prisma where clause from a device filter
 * Since device type is a runtime property (from User-Agent), we evaluate it immediately
 * and return either no constraint (match) or an impossible condition (no match)
 */
const buildDeviceFilterWhereClause = (
  filter: TSegmentDeviceFilter,
  deviceType?: "phone" | "desktop"
): Prisma.ContactWhereInput => {
  // If no device type provided, skip device filter (return no constraint)
  if (!deviceType) {
    return {};
  }

  const { qualifier, value } = filter;
  const { operator } = qualifier;

  // Evaluate device filter immediately since it's a runtime property
  let matches: boolean;
  if (operator === "equals") {
    matches = deviceType === value;
  } else if (operator === "notEquals") {
    matches = deviceType !== value;
  } else {
    matches = false;
  }

  if (matches) {
    // Device matches - return empty constraint (effectively "true")
    return {};
  } else {
    // Device doesn't match - return impossible condition (effectively "false")
    // This ensures the query won't match any contacts
    return { id: "__DEVICE_FILTER_NO_MATCH__" };
  }
};

/**
 * Builds a Prisma where clause from a survey interaction filter.
 * "seen" maps to Display rows, "started responding to" maps to Response rows (any),
 * "completed" maps to Response rows with finished=true. Negative operators wrap the
 * positive clause in NOT, meaning "no matching interaction within the window".
 * "any" scope matches interactions with any workspace-visible survey (ENG-6870, see
 * `isWorkspaceVisibleForAnyScope`); "specific" scope constrains to the chosen ids.
 *
 * Operator semantics and the window boundary come from the shared spec in `survey-interaction.ts`,
 * which the in-memory evaluator (contact-sync hot path) also uses — keeping the two paths identical.
 */
const buildSurveyInteractionFilterWhereClause = (
  filter: TSegmentSurveyInteractionFilter
): Prisma.ContactWhereInput => {
  const { value } = filter;
  const semantics = SURVEY_INTERACTION_SEMANTICS[filter.qualifier.operator];
  const windowStart = getSurveyInteractionWindowStart(value, new Date());

  const some = {
    ...(value.surveyScope === "specific"
      ? { surveyId: { in: value.surveyIds } }
      : { survey: effectivelyWorkspaceVisibleWhere }),
    ...(semantics.requireFinished ? { finished: true } : {}),
    createdAt: { gte: windowStart },
  };

  const relationClause: Prisma.ContactWhereInput =
    semantics.source === "displays" ? { displays: { some } } : { responses: { some } };

  return semantics.negate ? { NOT: relationClause } : relationClause;
};

/**
 * Builds a Prisma where clause from a segment filter
 */
const buildSegmentFilterWhereClause = async (
  filter: TSegmentSegmentFilter,
  segmentPath: Set<string>,
  directoryId: string,
  workspaceId: string,
  deviceType?: "phone" | "desktop"
): Promise<Prisma.ContactWhereInput> => {
  const { root, qualifier } = filter;
  const { segmentId } = root;

  if (segmentPath.has(segmentId)) {
    logger.error(
      { segmentId, path: Array.from(segmentPath) },
      "Circular reference detected in segment filter"
    );
    return {};
  }

  const segment = await getSegment(segmentId);

  if (!segment) {
    logger.error({ segmentId }, "Segment not found");
    return {};
  }

  // `getSegment` looks up by id alone, and `segmentId` comes from a caller-authored filter tree. Without
  // this check a user could nest another directory's segment inside their own and have its filters
  // evaluated against contacts they control — probing seeded attribute values against the resulting
  // membership reveals the other team's targeting rules. A segment of another workspace on the same
  // directory is shared with this one (decision 24).
  if (segment.directoryId !== directoryId) {
    logger.error(
      { segmentId, segmentDirectoryId: segment.directoryId, directoryId },
      "Refusing to resolve a segment filter referencing another directory's segment"
    );
    return {};
  }

  // Another workspace's private segment is its survey's own filter, never shared (decision 24).
  if (!isSegmentVisibleToWorkspace(segment, workspaceId)) {
    logger.error(
      { segmentId, segmentWorkspaceId: segment.workspaceId, workspaceId },
      "Refusing to resolve a segment filter referencing another workspace's private segment"
    );
    return {};
  }

  const newPath = new Set(segmentPath);
  newPath.add(segmentId);

  const nestedWhereClause = await processFilters(
    segment.filters,
    newPath,
    directoryId,
    workspaceId,
    deviceType
  );
  const hasNestedConditions = Object.keys(nestedWhereClause).length > 0;

  if (qualifier.operator === "userIsIn") {
    return nestedWhereClause;
  }

  if (qualifier.operator === "userIsNotIn") {
    if (!hasNestedConditions) {
      return { id: "__SEGMENT_FILTER_NO_MATCH__" };
    }

    return { NOT: nestedWhereClause };
  }

  return {};
};

/**
 * Recursively processes a segment filter or group and returns a Prisma where clause
 */
const processSingleFilter = async (
  filter: TSegmentFilter,
  segmentPath: Set<string>,
  directoryId: string,
  workspaceId: string,
  deviceType?: "phone" | "desktop"
): Promise<Prisma.ContactWhereInput> => {
  const { root } = filter;

  switch (root.type) {
    case "attribute":
      return await buildAttributeFilterWhereClause(filter as TSegmentAttributeFilter, directoryId);
    case "person":
      return await buildPersonFilterWhereClause(filter as TSegmentPersonFilter, directoryId);
    case "device":
      return buildDeviceFilterWhereClause(filter as TSegmentDeviceFilter, deviceType);
    case "segment":
      return await buildSegmentFilterWhereClause(
        filter as TSegmentSegmentFilter,
        segmentPath,
        directoryId,
        workspaceId,
        deviceType
      );
    case "surveyInteraction":
      return buildSurveyInteractionFilterWhereClause(filter as TSegmentSurveyInteractionFilter);
    default:
      return {};
  }
};

/**
 * Recursively processes filters and returns a combined Prisma where clause
 */
const processFilters = async (
  filters: TBaseFilters,
  segmentPath: Set<string>,
  directoryId: string,
  workspaceId: string,
  deviceType?: "phone" | "desktop"
): Promise<Prisma.ContactWhereInput> => {
  if (filters.length === 0) return {};

  // AND-before-OR precedence, identical to the in-memory `combineFilterResults`: consecutive `and`
  // connectors form one AND group, an `or` connector starts a new group, and the segment matches if
  // ANY group matches. This produces `{ OR: [{ AND: [...] }, ...] }` rather than a flat
  // `{ AND: [...], OR: [...] }` (which Prisma would AND together, giving `(A ∧ B) ∧ C` where the
  // shared boolean evaluator gives `(A ∧ B) ∨ C`). Keeping both paths on the same precedence is the
  // parity invariant survey-interaction filters rely on.
  const andGroups: Prisma.ContactWhereInput[][] = [];
  // `null` marks a started-but-still-empty group so an all-match-all group ("true") is not confused
  // with "no group yet". An empty `{}` clause means match-all, which is the identity for AND, so it is
  // dropped from its group; a group that ends up empty is therefore an unconditional match.
  let currentGroup: Prisma.ContactWhereInput[] | null = null;

  for (let i = 0; i < filters.length; i++) {
    const { resource, connector } = filters[i];

    const whereClause = isResourceFilter(resource)
      ? await processSingleFilter(resource, segmentPath, directoryId, workspaceId, deviceType)
      : await processFilters(resource, segmentPath, directoryId, workspaceId, deviceType);

    // The first filter's connector is `null` and always starts the first group; from then on an `or`
    // connector opens a new AND group.
    if (currentGroup === null || (i > 0 && connector === "or")) {
      if (currentGroup !== null) andGroups.push(currentGroup);
      currentGroup = [];
    }

    if (Object.keys(whereClause).length > 0) {
      currentGroup.push(whereClause);
    }
  }
  if (currentGroup !== null) andGroups.push(currentGroup);

  // Drop groups left empty after match-all clauses were skipped (e.g. a runtime device filter built
  // without a deviceType, or a missing nested segment — non-constraining at build time). This mirrors
  // the previous "skip empty clauses" behavior: an empty clause contributes nothing rather than
  // collapsing an OR branch to match-all. Interaction filters always emit a concrete clause, so their
  // OR-of-AND precedence is unaffected.
  const nonEmptyGroups = andGroups.filter((group) => group.length > 0);

  if (nonEmptyGroups.length === 0) return {};

  // Single AND group (no `or` connectors, or a single filter): keep the historical `{ AND: [...] }`
  // shape so pure-AND / single-filter segments are byte-identical to before — only genuinely mixed
  // AND/OR segments change shape (from the old flat `{ AND, OR }` to correct OR-of-AND groups).
  if (nonEmptyGroups.length === 1) return { AND: nonEmptyGroups[0] };

  const groupClauses = nonEmptyGroups.map((group) => (group.length === 1 ? group[0] : { AND: group }));
  return { OR: groupClauses };
};

/**
 * Transforms a segment filter into a Prisma query for contacts
 * @param segmentId - The segment ID being evaluated
 * @param filters - The segment filters
 * @param directoryId - The contact directory evaluated against: its contacts and attribute keys (decision 24)
 * @param workspaceId - The workspace evaluating it: a nested segment must be shared, or private to it
 * @param deviceType - Optional device type for runtime device filter evaluation
 */
export const segmentFilterToPrismaQuery = reactCache(
  async (
    segmentId: string,
    filters: TBaseFilters,
    directoryId: string,
    workspaceId: string,
    deviceType?: "phone" | "desktop"
  ) => {
    try {
      const baseWhereClause = {
        directoryId,
      };

      // Initialize an empty stack for tracking the current evaluation path
      const segmentPath = new Set<string>([segmentId]);
      const filtersWhereClause = await processFilters(
        filters,
        segmentPath,
        directoryId,
        workspaceId,
        deviceType
      );

      const whereClause = {
        AND: [baseWhereClause, filtersWhereClause],
      };

      return ok({ whereClause });
    } catch (error) {
      logger.error({ error, segmentId, directoryId }, "Error transforming segment filter to Prisma query");
      return err({
        type: "bad_request",
        message: "Failed to convert segment filters to Prisma query",
        details: [{ field: "segment", issue: "Invalid segment filters" }],
      });
    }
  }
);
