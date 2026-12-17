import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { RESPONSE_COUNT_CAP, type TResponseCount, responseCountRelation } from "@/lib/response/count-cap";

export type TResponseCountPrecision = "capped" | "exact";

/**
 * How many responses match `where`, a predicate over `"Response" r`, and whether that number is exact.
 *
 * Hand-written on purpose. The capped count is `count(*)` over a `LIMIT`ed subquery, so PostgreSQL
 * stops once the cap is reached, and the subquery must not be ordered: an `ORDER BY` makes it find and
 * sort every match before the limit applies. Prisma's `count({ take })` always adds
 * `ORDER BY "id"`, which made a capped count of a 1M-response workspace slower than an exact one
 * (ENG-3799).
 *
 * `exact` is a plain `count(*)` and always reports `eq`; callers allow it only on an anchored scope.
 * `cap` can only narrow {@link RESPONSE_COUNT_CAP}.
 */
export const countResponsesMatching = async (
  where: Prisma.Sql,
  precision: TResponseCountPrecision,
  cap: number = RESPONSE_COUNT_CAP
): Promise<TResponseCount> => {
  if (precision === "exact") {
    const [row] = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(*)::bigint AS count FROM "Response" r WHERE ${where}
    `;

    return { count: Number(row?.count ?? 0), relation: "eq" };
  }

  const effectiveCap = Math.min(cap, RESPONSE_COUNT_CAP);
  const [row] = await prisma.$queryRaw<{ count: bigint }[]>`
    SELECT count(*)::bigint AS count
    FROM (SELECT 1 FROM "Response" r WHERE ${where} LIMIT ${effectiveCap}) AS capped
  `;
  const count = Number(row?.count ?? 0);

  return { count, relation: responseCountRelation(count, effectiveCap) };
};
