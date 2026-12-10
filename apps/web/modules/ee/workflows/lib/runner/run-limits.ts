/**
 * Fixed numbers of the run queue, its cap and the run time limit (ADR 0087, 0088). The four that a
 * self-hosted installation sizes to its servers are environment variables (`WORKFLOW_RUN_*`,
 * `WORKFLOW_HTTP_REQUEST_TIMEOUT_MS`); these are not settings.
 */

/** The first wait of a run or a "Don't wait" request over its organization's cap. */
export const WORKFLOW_RUN_WAIT_FIRST_DELAY_MS = 5_000;

/**
 * The longest wait between two checks. A waiting job is picked up and put back once per delay, so a
 * long line for one organization is steady work for Redis and Postgres; this keeps it to one check a
 * minute per waiting job.
 */
export const WORKFLOW_RUN_WAIT_MAX_DELAY_MS = 60_000;

/**
 * How long past its deadline a run still `running` is failed by the repair job: the time limit plus
 * this. It follows from the time limit, so it is no setting of its own.
 */
export const WORKFLOW_RUN_DEADLINE_GRACE_MS = 2 * 60 * 1000;

/** A "Don't wait" request still sending this long after it got its slot is marked failed. */
export const WORKFLOW_HTTP_REQUEST_STUCK_SENDING_MAX_AGE_MS = 10 * 60 * 1000;

/** The admission transaction is a lock, two counts and one write; waiting longer than this is a fault. */
export const WORKFLOW_RUN_ADMISSION_TRANSACTION_WAIT_MS = 5_000;
export const WORKFLOW_RUN_ADMISSION_TRANSACTION_TIMEOUT_MS = 10_000;

/**
 * The next wait behind the cap: 5 seconds at first, then twice the last one, up to a minute. The last
 * one is null for the first check.
 */
export const getNextWaitDelayMs = (previousDelayMs: number | null): number => {
  if (previousDelayMs === null || previousDelayMs < WORKFLOW_RUN_WAIT_FIRST_DELAY_MS) {
    return WORKFLOW_RUN_WAIT_FIRST_DELAY_MS;
  }
  return Math.min(WORKFLOW_RUN_WAIT_MAX_DELAY_MS, previousDelayMs * 2);
};
