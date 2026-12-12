import { Prisma } from "@formbricks/database/prisma";
import { escapeLikePattern } from "@/lib/utils/like-pattern";

/** A LIKE pattern matching `value` anywhere, with its own wildcards escaped. */
const toContainsPattern = (value: string): string => `%${escapeLikePattern(value)}%`;

/**
 * One attribute key's distinct non-empty values, in value order, bounded at the database.
 *
 * Raw SQL on purpose: Prisma's `distinct` on `findMany` de-duplicates in the client after reading every
 * matching row, which on a large workspace would pull the whole attribute into memory (ENG-7983).
 * `SELECT DISTINCT … ORDER BY … LIMIT` lets PostgreSQL walk the `(attributeKeyId, value)` index in order
 * and stop at the limit. Number and date keys return the stored string `value`, which mirrors the typed
 * column on write.
 *
 * `directoryId` scopes the read to a key of that directory: a key of another directory reads nothing.
 * Omit it only when the key was already resolved inside the caller's authorized directory.
 */
export const buildAttributeValuesQuery = ({
  attributeKeyId,
  directoryId,
  search,
  limit,
}: {
  attributeKeyId: string;
  directoryId?: string;
  search?: string;
  limit: number;
}): Prisma.Sql => {
  const directoryCondition = directoryId
    ? Prisma.sql`AND EXISTS (
        SELECT 1 FROM "ContactAttributeKey"
        WHERE "id" = ${attributeKeyId} AND "directoryId" = ${directoryId}
      )`
    : Prisma.empty;
  const searchCondition = search ? Prisma.sql`AND "value" ILIKE ${toContainsPattern(search)}` : Prisma.empty;

  return Prisma.sql`
    SELECT DISTINCT "value"
    FROM "ContactAttribute"
    WHERE "attributeKeyId" = ${attributeKeyId}
      AND "value" <> ''
      ${directoryCondition}
      ${searchCondition}
    ORDER BY "value" ASC
    LIMIT ${limit}
  `;
};
