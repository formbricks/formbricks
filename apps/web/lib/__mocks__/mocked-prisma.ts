import type { Mock } from "vitest";
import type { Prisma, PrismaClient } from "@formbricks/database/prisma";

type TModelPayload = { objects: object; scalars: object };

type TFixture<T> = T extends Date | Uint8Array
  ? T
  : T extends readonly (infer Item)[]
    ? TFixture<Item>[]
    : T extends object
      ? { [K in keyof T]?: TFixture<T[K]> }
      : T;

type TRelation<R> = R extends readonly (infer Item)[] ? TRow<Item>[] : R extends null ? null : TRow<R>;

/** What some `select` or `include` could return: every column and relation is known, and none is required. */
type TRow<P> = P extends TModelPayload
  ? TFixture<P["scalars"]> & { [K in keyof P["objects"]]?: TRelation<P["objects"][K]> } & {
      _count?: { [K in keyof P["objects"]]?: number };
    }
  : never;

type TAggregates<P extends TModelPayload> = {
  _count?: number | ({ _all?: number } & { [K in keyof P["scalars"]]?: number });
  _sum?: { [K in keyof P["scalars"]]?: P["scalars"][K] | null };
  _avg?: { [K in keyof P["scalars"]]?: number | null };
  _min?: { [K in keyof P["scalars"]]?: P["scalars"][K] | null };
  _max?: { [K in keyof P["scalars"]]?: P["scalars"][K] | null };
};

type TBatch = { count: number };

type TMethodResults<P extends TModelPayload> = {
  aggregate: TAggregates<P>;
  count: number;
  create: TRow<P>;
  createMany: TBatch;
  createManyAndReturn: TRow<P>[];
  delete: TRow<P>;
  deleteMany: TBatch;
  findFirst: TRow<P> | null;
  findFirstOrThrow: TRow<P>;
  findMany: TRow<P>[];
  findUnique: TRow<P> | null;
  findUniqueOrThrow: TRow<P>;
  groupBy: (TFixture<P["scalars"]> & TAggregates<P>)[];
  update: TRow<P>;
  updateMany: TBatch;
  updateManyAndReturn: TRow<P>[];
  upsert: TRow<P>;
};

type TMockedDelegate<D, P extends TModelPayload> = {
  [M in keyof D & keyof TMethodResults<P>]: D[M] extends (...args: infer Args) => unknown
    ? Mock<(...args: Required<Args>) => Promise<TMethodResults<P>[M]>>
    : never;
};

/** A hand-built transaction client that holds only what the code under test calls. */
type TTransactionStandIn = { [K in keyof Prisma.TransactionClient]?: unknown };

type TMockedPrisma = {
  [K in Exclude<keyof PrismaClient, `$${string}` | symbol>]: PrismaClient[K] extends {
    [key: symbol]: { types: { payload: infer P extends TModelPayload } };
  }
    ? TMockedDelegate<PrismaClient[K], P>
    : never;
} & {
  $queryRaw: Mock<(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Promise<unknown>>;
  $transaction: Mock<
    (run: (tx: TTransactionStandIn) => Promise<unknown>, options?: object) => Promise<unknown>
  >;
};

/**
 * `vi.mocked` for a mocked Prisma client. Prisma types a method's result from the query's `select`, which
 * `vi.mocked(fn, { partial: true })` cannot see: it rejects an included relation, and a row in a list that lacks
 * a column. Here a fixture may leave out any column or relation, so no `as never` is needed. A wrong value stays
 * a type error, and so does an unknown column in an object literal passed straight to `mockResolvedValue`;
 * TypeScript does not report an unknown column in a variable or a callback's return value.
 *
 * `$transaction` also accepts a callback run on a stand-in client, whose methods are not checked.
 *
 * @example mockedPrisma(prisma).contact.findMany.mockResolvedValue([{ id: "c1", workspace: { id: "w1" } }]);
 */
export const mockedPrisma = (client: PrismaClient): TMockedPrisma => client as unknown as TMockedPrisma;
