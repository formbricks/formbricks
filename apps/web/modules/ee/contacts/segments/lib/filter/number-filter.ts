import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import type { TSegmentAttributeFilter } from "@formbricks/types/segment";
import { whereDirectoryAttributeKey } from "@/lib/contacts/attribute-key-scope";

export type NumberFilterContext = {
  directoryId: string;
  contactId?: string;
  unmigratedByKey: Map<string, boolean>;
};

// SQL operator mapping for number filters
const SQL_OPERATORS: Record<string, string> = {
  greaterThan: ">",
  greaterEqual: ">=",
  lessThan: "<",
  lessEqual: "<=",
};

// Regex pattern for validating numeric strings in SQL
const NUMBER_PATTERN_SQL = String.raw`^-?[0-9]+(\.[0-9]+)?$`;

/**
 * Builds a Prisma where clause for number attribute filters.
 * Uses a clean Prisma query when all rows have valueNumber populated (post-backfill).
 * Falls back to a raw SQL subquery for un-migrated rows (valueNumber NULL, value contains numeric string).
 *
 * TODO: After the backfill script has been run and all valueNumber columns are populated,
 * remove the un-migrated fallback path entirely.
 */
export const buildNumberAttributeFilterWhereClause = async (
  filter: TSegmentAttributeFilter,
  { directoryId, contactId, unmigratedByKey }: NumberFilterContext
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

  let hasUnmigratedRows = unmigratedByKey.get(contactAttributeKey);
  if (hasUnmigratedRows === undefined) {
    const row = await prisma.contactAttribute.findFirst({
      where: {
        attributeKey: { ...whereDirectoryAttributeKey(directoryId, contactAttributeKey), dataType: "number" },
        // Identify needs only its own contact's rows: the full probe reads the whole table once nothing is left to migrate.
        ...(contactId === undefined ? {} : { contactId }),
        valueNumber: null,
      },
      select: { id: true },
    });

    hasUnmigratedRows = row !== null;
    unmigratedByKey.set(contactAttributeKey, hasUnmigratedRows);
  }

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
    ${contactId === undefined ? "" : 'AND ca."contactId" = $5'}
    AND ca."valueNumber" IS NULL
    AND ca.value ~ $3
    AND ca.value::double precision ${sqlOp} $2
    `,
    contactAttributeKey,
    numericValue,
    NUMBER_PATTERN_SQL,
    directoryId,
    ...(contactId === undefined ? [] : [contactId])
  );

  if (unmigratedMatchingIds.length === 0) {
    return migratedFilter;
  }

  const contactIds = unmigratedMatchingIds.map((r) => r.contactId);

  return {
    OR: [migratedFilter, { id: { in: contactIds } }],
  };
};
