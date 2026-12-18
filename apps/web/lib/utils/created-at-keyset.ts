import { z } from "zod";
import { ZId } from "@formbricks/types/common";

/** Which end of a `createdAt` list a page starts from: `desc` is newest first. */
export const ZCreatedAtOrder = z.enum(["desc", "asc"]);

export type TCreatedAtOrder = z.infer<typeof ZCreatedAtOrder>;

/** A row's place in a `createdAt` list: the timestamp, with the id to break ties. */
export type TCreatedAtPosition = { createdAt: Date; id: string };

/**
 * One page of a list ordered by `(createdAt, id)`: at most `take` rows, in `order`, strictly after `after`
 * (none: from the start). The id breaks ties, so two rows created in the same millisecond are neither
 * skipped nor repeated between pages.
 */
export type TCreatedAtKeyset = {
  take: number;
  order: TCreatedAtOrder;
  after: TCreatedAtPosition | null;
};

export const ZCreatedAtKeyset = z.object({
  take: z.int().min(1),
  order: ZCreatedAtOrder,
  after: z.object({ createdAt: z.date(), id: ZId }).nullable(),
});

/**
 * The rows strictly after `after` in `order` by `(createdAt, id)`, for a model with `createdAt` and `id`.
 *
 * Prisma cannot write the row-constructor predicate (`(created_at, id) < ($1, $2)`) that
 * `app/api/v3/lib/keyset-cursor.ts` uses for large tables, so this is the `OR` form. The extra `lte` (or
 * `gte`) bound lets a `(…, createdAt)` index start its range scan at the position. Built from the position's own values,
 * never by looking its row up again, so a row deleted between pages doesn't end the walk.
 */
export const whereAfterCreatedAt = (order: TCreatedAtOrder, after: TCreatedAtPosition) =>
  order === "desc"
    ? {
        createdAt: { lte: after.createdAt },
        OR: [{ createdAt: { lt: after.createdAt } }, { id: { lt: after.id } }],
      }
    : {
        createdAt: { gte: after.createdAt },
        OR: [{ createdAt: { gt: after.createdAt } }, { id: { gt: after.id } }],
      };

/**
 * The Prisma `where`, `orderBy` and `take` of a keyset page. `where` is `undefined` on the first page, so
 * the caller's own filter goes to Prisma unchanged; otherwise the caller ANDs it with its filter.
 */
export const createdAtKeysetArgs = ({ take, order, after }: TCreatedAtKeyset) => ({
  where: after ? whereAfterCreatedAt(order, after) : undefined,
  orderBy: [{ createdAt: order }, { id: order }],
  take,
});

/**
 * Compares two rows in `order` by `(createdAt, id)`: the order `createdAtKeysetArgs` reads them in, so rows
 * of two tables merge into one list in the order each table returns them. Ids are compared by code unit,
 * which matches PostgreSQL's ordering for cuids (lowercase letters and digits).
 */
export const compareCreatedAt =
  (order: TCreatedAtOrder) =>
  (a: TCreatedAtPosition, b: TCreatedAtPosition): number => {
    let ascending = a.createdAt.getTime() - b.createdAt.getTime();
    if (ascending === 0 && a.id !== b.id) ascending = a.id < b.id ? -1 : 1;
    if (ascending === 0) return 0;
    return order === "asc" ? ascending : -ascending;
  };
