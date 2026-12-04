import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";

/**
 * Waits until `waiters` other sessions are queued behind the locks `tx` holds, so a race test can prove the
 * competing work actually reached the lock instead of relying on a sleep. `pg_blocking_pids` names, for a
 * waiting backend, the backends blocking it. The count follows that chain: of two updates to a row `tx`
 * holds, only the first waits on `tx` itself, and the second waits on the first's tuple lock.
 * The deadline is on the monotonic clock, so a test that fakes `Date` still times out.
 */
export const waitForBlockOn = async (
  tx: Prisma.TransactionClient,
  { timeoutMs = 8_000, waiters = 1 }: { timeoutMs?: number; waiters?: number } = {}
): Promise<void> => {
  const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS "pid"`;
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
      WITH RECURSIVE queued("pid") AS (
        SELECT a."pid" FROM pg_stat_activity a WHERE ${pid}::int = ANY(pg_blocking_pids(a."pid"))
        UNION
        SELECT a."pid" FROM pg_stat_activity a JOIN queued q ON q."pid" = ANY(pg_blocking_pids(a."pid"))
      )
      SELECT count(*)::int AS "waiting" FROM queued`;
    if (waiting >= waiters) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`fewer than ${waiters} blocked on the transaction's lock`);
};

/**
 * Locks the user's row `FOR UPDATE` in `tx`, as a Revoke or a member removal holds it while it ends the
 * user's grants: what a code exchange's grant claim and a grant write wait on (`FOR KEY SHARE`).
 */
export const lockUserRow = async (tx: Prisma.TransactionClient, userId: string): Promise<void> => {
  await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
};

/**
 * `Promise.all` that rejects only once every promise has settled: the first rejection, in input order,
 * otherwise the values in input order. Use it for the requests a race test sends together, so a request
 * that fails early can't hand control back while its sibling is still writing, into the next test's reset.
 */
export const allSettledOrThrow = async <T>(promises: readonly Promise<T>[]): Promise<T[]> => {
  const settled = await Promise.allSettled(promises);
  const values: T[] = [];
  for (const result of settled) {
    if (result.status === "rejected") throw result.reason;
    values.push(result.value);
  }
  return values;
};

/**
 * Runs `hold` in a transaction, which takes the locks; starts `work`; and commits once `waiters` sessions
 * are queued behind those locks, so the work runs only after it reached them. Answers the work's result.
 *
 * When the wait fails, the transaction rolls back first, and the work already started is let finish
 * before the error is rethrown: never while the locks are held, and never into the next test's reset of
 * the shared database. A rejection of the work is caught as soon as it starts, so none goes unhandled.
 * Work made of several requests must itself wait for all of them (`allSettledOrThrow`), or "let finish"
 * covers only the first to fail.
 */
export const startWhileLocked = async <T>(
  hold: (tx: Prisma.TransactionClient) => Promise<unknown>,
  work: () => Promise<T>,
  { waiters = 1 }: { waiters?: number } = {}
): Promise<T> => {
  let started: Promise<PromiseSettledResult<T>> | undefined;
  try {
    await prisma.$transaction(
      async (tx) => {
        await hold(tx);
        // A query on `tx` fails once its timeout has rolled it back: the work then never starts without
        // the locks `hold` took.
        await tx.$queryRaw`SELECT 1`;
        started = work().then(
          (value) => ({ status: "fulfilled", value }) as const,
          (reason: unknown) => ({ status: "rejected", reason }) as const
        );
        await waitForBlockOn(tx, { waiters });
      },
      { timeout: 15_000 }
    );
  } catch (error) {
    await started;
    throw error;
  }
  if (!started) throw new Error("the work was not started");
  const settled = await started;
  if (settled.status === "rejected") throw settled.reason;
  return settled.value;
};
