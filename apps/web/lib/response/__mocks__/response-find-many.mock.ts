import { Prisma } from "@formbricks/database/prisma";

type TPagedRow = { id: string; createdAt: Date };

type TFindManyArgs = {
  where?: Prisma.ResponseWhereInput;
  skip?: number;
  take?: number;
  cursor?: unknown;
};

const toComparable = (value: string | Date) => (value instanceof Date ? value.getTime() : value);

/** The two sides of an ordering comparison, which throws when they are not of one type (NaN would answer false). */
const sides = (value: string | Date, bound: string | Date | (string | Date)[]) => {
  const [left, right] = [toComparable(value), toComparable(bound as string | Date)];
  if (typeof left !== typeof right) throw new Error("In-memory findMany compares a date with a string");
  return [left, right] as const;
};

const compareDesc = (a: string | number, b: string | number) => {
  if (a === b) return 0;
  return a < b ? 1 : -1;
};

const matchesCondition = (value: string | Date, condition: unknown): boolean => {
  if (typeof condition === "string" || condition instanceof Date) {
    return toComparable(value) === toComparable(condition);
  }

  return Object.entries(condition as Record<string, string | Date | (string | Date)[]>).every(
    ([operator, bound]) => {
      if (operator === "in")
        return (bound as (string | Date)[]).map(toComparable).includes(toComparable(value));
      if (operator === "lt") return ((l, r) => l < r)(...sides(value, bound));
      if (operator === "lte") return ((l, r) => l <= r)(...sides(value, bound));
      if (operator === "gt") return ((l, r) => l > r)(...sides(value, bound));
      if (operator === "gte") return ((l, r) => l >= r)(...sides(value, bound));
      throw new Error(`In-memory findMany does not support the "${operator}" operator`);
    }
  );
};

const matchesWhere = (row: TPagedRow, where: Prisma.ResponseWhereInput): boolean =>
  Object.entries(where).every(([key, condition]) => {
    if (key === "AND") return (condition as Prisma.ResponseWhereInput[]).every((w) => matchesWhere(row, w));
    if (key === "OR") return (condition as Prisma.ResponseWhereInput[]).some((w) => matchesWhere(row, w));
    // Every row belongs to the survey under test.
    if (key === "surveyId") return true;
    if (key === "id" || key === "createdAt") return matchesCondition(row[key], condition);
    throw new Error(`In-memory findMany does not support the "${key}" where key`);
  });

/**
 * In-memory stand-in for `prisma.response.findMany` over `rows`, for tests that page through every
 * response of a survey. It evaluates the part of `where` the batch loops use (`AND`, `OR`, and `id` or
 * `createdAt` by equality, `in`, `lt`, `lte`, `gt` or `gte`), sorts by `createdAt desc, id desc` and applies `skip` and
 * `take`. Anything else throws, so a query it cannot evaluate fails the test instead of passing.
 *
 * `rows` is read on every call, so a test can delete one between batches.
 */
export const createInMemoryResponseFindMany =
  <T extends TPagedRow>(rows: T[]) =>
  ({ where = {}, skip = 0, take, cursor }: TFindManyArgs): Promise<T[]> =>
    Promise.try(() => {
      if (cursor !== undefined) throw new Error("In-memory findMany does not support Prisma's cursor option");

      const ordered = rows
        .filter((row) => matchesWhere(row, where))
        .sort((a, b) => compareDesc(a.createdAt.getTime(), b.createdAt.getTime()) || compareDesc(a.id, b.id));

      return ordered.slice(skip, take === undefined ? undefined : skip + take);
    });

/** `prisma.response.count` over `rows`, for the same `where` as `createInMemoryResponseFindMany`. */
export const createInMemoryResponseCount =
  <T extends TPagedRow>(rows: T[]) =>
  ({ where = {} }: Pick<TFindManyArgs, "where">): Promise<number> =>
    Promise.try(() => rows.filter((row) => matchesWhere(row, where)).length);

/**
 * `prisma.response.findFirst` over `rows`, for the newest one: it throws on any order but newest first, so a
 * query that asks for the oldest fails the test instead of getting the newest.
 */
export const createInMemoryResponseFindFirst =
  <T extends TPagedRow>(rows: T[]) =>
  async ({
    where = {},
    orderBy,
  }: Pick<TFindManyArgs, "where"> & { orderBy?: unknown }): Promise<T | null> => {
    if (JSON.stringify(orderBy) !== JSON.stringify({ createdAt: "desc" })) {
      throw new Error("In-memory findFirst supports only the order { createdAt: 'desc' }");
    }
    const [newest] = await createInMemoryResponseFindMany(rows)({ where, take: 1 });
    return newest ?? null;
  };
