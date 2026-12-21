import { createClient } from "redis";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { flushAfter } from "@/integration/after";
// The harness client itself, not the bare package: only it is built with query events (db-boolean.ts).
// The integration config aliases `@formbricks/database` to this same module, so it is one instance.
import { prisma } from "@/integration/db-boolean";
import { resetAuthzedFreshnessMemo } from "@/lib/authzed/outbox-freshness";
import { resetSurveyVisibilityReadinessMemo } from "@/lib/authzed/scope-readiness";
import { HARNESS_REDIS_DB } from "./test-database";

/**
 * Counts the SQL statements a call sends to PostgreSQL, so a test can fail a hot path that starts
 * issuing one query per row (ENG-3802). Integration harness only: production code counts nothing.
 *
 * The source is Prisma's `query` event on the harness client (`db-boolean.ts`). Prisma emits one event
 * per statement it executed, before the awaited call resolves. A statement that fails emits nothing,
 * and of the transaction control statements only `COMMIT` and `ROLLBACK` are emitted; all of them are
 * left out here, so an interactive transaction counts its data statements only.
 * `query-count.integration.test.ts` proves each of those claims against the real database.
 *
 * A measure counts every statement emitted while it is open, from the moment `fn` starts until it
 * settles. Seeding and setup run before it opens, and `after()` work queued earlier is flushed first, so
 * neither is counted. It is a window in time, not an async context: Prisma emits a plain read's event from
 * its own executor, where AsyncLocalStorage holds no store (the self-test showed reads arriving with
 * none), so a context could not tell the call's statements from anyone's. A window is exact here because
 * integration files run one at a time (`fileParallelism: false`) and a test awaits each measure; two
 * measures open at once throw rather than share a window.
 *
 * Prisma batches `Promise.all` of `findUnique` calls into one statement. That hides an N+1 a sequential
 * loop shows, so a test proves growth with a loop.
 */

/**
 * Freeze the monotonic clock (`performance.now`) for every test in the calling file, and leave every
 * other timer real. Two authorization memos, the AuthZed freshness guard and the survey-visibility
 * readiness check, reuse an answer for one second of `performance.now`. On a slow runner a measure that
 * outlasts that second would read PostgreSQL again mid-window, and a warm measure that starts more than
 * a second after the cold one would too: exact budgets would flake. Frozen, each memo is decided once
 * after `resetToCold` and holds for the rest of the test. Call it once, at the top of a count test file.
 */
export const freezeMonotonicClock = (): void => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["performance"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
};

const TRANSACTION_CONTROL = /^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i;

let open: string[] | null = null;

prisma.$on("query", (event) => {
  // The SQL text only: `event.params` holds bound values, which may be personal data, and stays unread.
  if (open === null || TRANSACTION_CONTROL.test(event.query)) return;
  open.push(event.query);
});

export type TQueryCount<T> = {
  result: T;
  /** Data statements the call sent, transaction control left out. */
  count: number;
  /** Their SQL text, in order, without parameters. */
  statements: string[];
};

/** Run `fn` and count the statements it sends. `after()` work queued earlier runs first, uncounted. */
export const countQueries = async <T>(fn: () => Promise<T>): Promise<TQueryCount<T>> => {
  await flushAfter();
  if (open !== null) throw new Error("countQueries: another measure is still open");
  const statements: string[] = [];
  open = statements;
  try {
    const result = await fn();
    return { result, count: statements.length, statements };
  } finally {
    open = null;
  }
};

/**
 * Collapse what varies between two runs of one statement: placeholder numbers, the length of an `IN`
 * list and whitespace. Two statements that differ only in those read as one.
 */
export const normaliseStatement = (sql: string): string =>
  sql
    .replace(/\$\d+/g, "?")
    .replace(/\(\s*\?(\s*,\s*\?)*\s*\)/g, "(?…)")
    .replace(/\s+/g, " ")
    .trim();

/** The statements grouped by normalised text, most repeated first: the per-row one leads. */
export const describeStatements = (statements: readonly string[]): string => {
  const counts = new Map<string, number>();
  for (const statement of statements) {
    const key = normaliseStatement(statement);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([sql, times]) => `${String(times).padStart(4)}× ${sql}`)
    .join("\n");
};

/** A failure message naming both runs' statements, grouped, so the repeated one is obvious. */
export const explainCounts = (
  label: string,
  runs: Record<string, Pick<TQueryCount<unknown>, "count" | "statements">>
): string =>
  [
    `${label}: query counts differ`,
    ...Object.entries(runs).map(
      ([name, run]) => `--- ${name}: ${run.count} statements\n${describeStatements(run.statements)}`
    ),
  ].join("\n");

/**
 * The invariant every list test checks: the small read sent statements at all, and the large one sent
 * exactly as many. On failure it prints both runs' statements, so the extra ones are named.
 */
export const expectFlatQueryCount = (
  label: string,
  small: [name: string, run: TQueryCount<unknown>],
  large: [name: string, run: TQueryCount<unknown>]
): void => {
  expect(small[1].count, `${label}: the ${small[0]} read sent no statements`).toBeGreaterThan(0);
  expect(large[1].count, explainCounts(label, { [small[0]]: small[1], [large[0]]: large[1] })).toBe(
    small[1].count
  );
};

const HARNESS_REDIS_DB_SUFFIX = `/${HARNESS_REDIS_DB}`;

/**
 * Forget every cache a hot path keeps between calls, so a measure starts cold: the harness Valkey
 * database (the dashboard decision cache and the other shared caches) and the two process memos the
 * authorization checks keep. Refuses to flush any Redis database but the harness's own.
 */
export const resetToCold = async (): Promise<void> => {
  const url = process.env.REDIS_URL ?? "";
  if (!url.endsWith(HARNESS_REDIS_DB_SUFFIX)) {
    throw new Error(
      `resetToCold flushes Redis, and only the harness database: REDIS_URL must end in ${HARNESS_REDIS_DB_SUFFIX}`
    );
  }
  const client = createClient({ url });
  await client.connect();
  try {
    await client.flushDb();
  } finally {
    await client.quit();
  }
  resetSurveyVisibilityReadinessMemo();
  resetAuthzedFreshnessMemo();
};

/**
 * Count `fn` cold. It runs once unmeasured first, so one-time lazy work (a module's first read, a
 * prepared lookup) is not charged to it; then every cache is reset and the second run is counted.
 */
export const countQueriesCold = async <T>(fn: () => Promise<T>): Promise<TQueryCount<T>> => {
  await fn();
  await resetToCold();
  return countQueries(fn);
};
