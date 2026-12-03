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
