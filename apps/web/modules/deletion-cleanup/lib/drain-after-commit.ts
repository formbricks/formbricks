import "server-only";
import { DELETION_CLEANUP_RUN_BUDGET_MS } from "./constants";
import { drainDeletionCleanups } from "./drain";

/**
 * How long a request waits for its cleanup after the commit. The drain's own run budget
 * (`DELETION_CLEANUP_RUN_BUDGET_MS`) only stops it starting another row; it does not interrupt a storage
 * call that hangs, so without this a stalled storage would hold a committed delete's answer open.
 */
export const POST_COMMIT_DRAIN_WAIT_MS = DELETION_CLEANUP_RUN_BUDGET_MS + 5000;

/**
 * Drain the cleanup rows a delete queued to run at once, after its commit, waiting at most
 * `POST_COMMIT_DRAIN_WAIT_MS`. Never throws: the rows are already gone, so a failure goes to `onError` and
 * what is left stays queued for the drain job. A drain still running when the wait ends keeps going, and a
 * row it never finishes stays leased for the drain job to retry.
 */
export const drainAfterCommit = async (
  ids: readonly string[],
  onError: (error: unknown) => void
): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Inside an async function, so a synchronous throw is caught like a rejection.
  const drain = (async () => {
    await drainDeletionCleanups({ ids });
  })().catch((error: unknown) => onError(error));
  try {
    await Promise.race([
      drain,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, POST_COMMIT_DRAIN_WAIT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};
