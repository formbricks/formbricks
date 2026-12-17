import "server-only";
import { type BatchObservableResult, metrics } from "@opentelemetry/api";
import { JOBS_QUEUE_NAMES, type JobsRuntimeWorkerEventHooks, type TJobsQueueName } from "@formbricks/jobs";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/lib/utils/loggable-error";

/**
 * Health of the BullMQ queues and their workers, for the jobs runtime only: whether jobs pile up, how
 * long the oldest one has waited, and whether each queue's worker still finishes jobs. Attributes are
 * the queue name and the job state, both fixed sets: never a job, run or organization id.
 *
 * Names carry their unit, like the AuthZed metrics (`lib/authzed/metrics.ts` says why).
 */
const meter = metrics.getMeter("formbricks.jobs");

/** The states counted per queue. `prioritized` and `waiting-children` are unused by our jobs. */
export const JOBS_QUEUE_COUNTED_STATES = ["waiting", "active", "delayed", "failed", "paused"] as const;

/** A collection that can't read Redis in this time observes nothing instead of holding up the export. */
export const JOBS_QUEUE_STATUS_READ_TIMEOUT_MS = 10_000;

const queueJobs = meter.createObservableGauge("formbricks_jobs_queue_jobs", {
  description: "Point-in-time BullMQ jobs per queue and state",
  unit: "{job}",
});

const oldestWaitingAge = meter.createObservableGauge("formbricks_jobs_queue_oldest_waiting_age_seconds", {
  description: "How long the oldest waiting job of a queue has waited; 0 when none waits",
  unit: "s",
});

/**
 * When the queue status was last read. A failed read observes nothing, and a cumulative reader keeps
 * exporting the last values, so this timestamp falling behind is what says they are stale.
 */
const statusLastRead = meter.createObservableGauge(
  "formbricks_jobs_queue_status_last_read_timestamp_seconds",
  {
    description: "Unix time at which the BullMQ queue status was last read",
    unit: "s",
  }
);

const stalledTotal = meter.createCounter("formbricks_jobs_stalled_total", {
  description: "BullMQ jobs found stalled: their lock expired while they were active",
});

const workerLastJob = meter.createGauge("formbricks_jobs_worker_last_job_timestamp_seconds", {
  description: "Unix time at which this process last finished (completed or failed) a job on the queue",
  unit: "s",
});

/**
 * The oldest-waiting read pages from the end workers take from, this many jobs at a time, for at most
 * `OLDEST_WAITING_MAX_PAGES` pages. Jobs pushed back onto that end (a hand-over, a stall recovery) have all
 * run before, so it stops at the first page holding a job that never ran: that job, and everything behind
 * it, joined from the other end in arrival order. The page cap keeps the read bounded per queue.
 */
const OLDEST_WAITING_PAGE_SIZE = 50;
const OLDEST_WAITING_MAX_PAGES = 10;

/** The fields of a BullMQ `Job` that say when it last started waiting. */
export interface TWaitingJob {
  /** When the job was added. Kept through every put-back, retry, hand-over and stall. */
  timestamp: number;
  /** When the job last became active; unset until it first runs. */
  processedOn?: number;
  /** The delay it was added with. (The job's own `delay` is reset to 0 once a delayed job is promoted.) */
  opts?: { delay?: number };
}

/**
 * When the job last started waiting. BullMQ (5.81) records no time for that: `moveToDelayed` and
 * `moveToWait` (a put-back or a hand-over), stalled recovery and a retry all leave `timestamp` as the
 * creation time, and promotion resets `delay`. So a job that has run counts from when it last became
 * active, which is never later than when it went back. That overstates its wait by the time it then spent
 * active and delayed (a hand-over: at most the run time limit; a put-back behind the cap: at most a
 * minute), rather than by its whole life since it was added. A job that never ran counts from the end of
 * the delay it was added with.
 */
const getWaitingSinceMs = (job: TWaitingJob): number =>
  Math.max(job.timestamp + (job.opts?.delay ?? 0), job.processedOn ?? 0);

/** The slice of a BullMQ `Queue` the status reads. */
export interface TJobsQueueStatusSource {
  getJobCounts(...types: string[]): Promise<Record<string, number>>;
  getJobs(types: "waiting"[], start: number, end: number, asc: boolean): Promise<TWaitingJob[]>;
}

interface TQueueStatus {
  queueName: TJobsQueueName;
  counts: Record<string, number>;
  oldestWaitingAgeSeconds: number;
}

/**
 * When the longest-waiting job started waiting, or `nowMs` when nothing waits. New jobs join the far end of
 * the wait list, but `moveToWait` (a hand-over) and stall recovery push a job back onto the end workers take
 * from, ahead of jobs that have waited longer. So this does not trust the very next job: it reads pages from
 * that end until it reaches a job that has never run.
 */
const readEarliestWaitingSinceMs = async (queue: TJobsQueueStatusSource, nowMs: number): Promise<number> => {
  let earliest = nowMs;
  for (let page = 0; page < OLDEST_WAITING_MAX_PAGES; page++) {
    const start = page * OLDEST_WAITING_PAGE_SIZE;
    // Pages are read one after another: each depends on whether the last one reached a never-run job.
    const jobs = await queue.getJobs(["waiting"], start, start + OLDEST_WAITING_PAGE_SIZE - 1, true);
    for (const job of jobs) earliest = Math.min(earliest, getWaitingSinceMs(job));
    const reachedNeverRunJob = jobs.some((job) => job.processedOn === undefined);
    if (reachedNeverRunJob || jobs.length < OLDEST_WAITING_PAGE_SIZE) break;
  }
  return earliest;
};

const readQueueStatus = async (
  queueName: TJobsQueueName,
  queue: TJobsQueueStatusSource,
  nowMs: number
): Promise<TQueueStatus> => {
  const [counts, waitingSinceMs] = await Promise.all([
    queue.getJobCounts(...JOBS_QUEUE_COUNTED_STATES),
    readEarliestWaitingSinceMs(queue, nowMs),
  ]);
  return { queueName, counts, oldestWaitingAgeSeconds: Math.max(0, nowMs - waitingSinceMs) / 1_000 };
};

const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number): Promise<T> => {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error(`Queue status read timed out after ${timeoutMs.toString()} ms`)),
          timeoutMs
        );
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
};

let queueStatusObserved = false;

/**
 * Start reporting every queue's status on each collection, read through the queues `getQueues` returns
 * (the jobs runtime's, once it has started). Idempotent, so a retried worker startup does not register
 * a second callback. Before the runtime is up nothing is observed.
 *
 * A failed read observes nothing rather than zeros, logs one warning for the collection, and leaves the
 * last-read timestamp behind. It never throws.
 */
export const observeJobsQueueStatus = (
  getQueues: () => Readonly<Record<TJobsQueueName, TJobsQueueStatusSource>> | undefined,
  timeoutMs = JOBS_QUEUE_STATUS_READ_TIMEOUT_MS
): void => {
  if (queueStatusObserved) return;
  queueStatusObserved = true;

  meter.addBatchObservableCallback(
    async (result: BatchObservableResult) => {
      let statuses: TQueueStatus[];
      try {
        const queues = getQueues();
        if (!queues) return;
        const nowMs = Date.now();
        statuses = await withTimeout(
          Promise.all(
            JOBS_QUEUE_NAMES.map((queueName) => readQueueStatus(queueName, queues[queueName], nowMs))
          ),
          timeoutMs
        );
      } catch (error) {
        logger.warn(
          { component: "jobs", ...loggableError(error), operation: "queue_status_metrics" },
          "Could not read BullMQ queue status for metrics"
        );
        return;
      }

      for (const { queueName, counts, oldestWaitingAgeSeconds } of statuses) {
        for (const state of JOBS_QUEUE_COUNTED_STATES) {
          result.observe(queueJobs, counts[state] ?? 0, { queue: queueName, state });
        }
        result.observe(oldestWaitingAge, oldestWaitingAgeSeconds, { queue: queueName });
      }
      result.observe(statusLastRead, Date.now() / 1_000);
    },
    [queueJobs, oldestWaitingAge, statusLastRead]
  );
};

const record = (add: () => void): void => {
  try {
    add();
  } catch {
    // Telemetry never changes what happens to a job.
  }
};

/** The jobs runtime's worker hooks: they record the worker metrics of this process. */
export const jobsWorkerMetricHooks: Required<JobsRuntimeWorkerEventHooks> = {
  onJobFinished: (queueName) => record(() => workerLastJob.record(Date.now() / 1_000, { queue: queueName })),
  onJobStalled: (queueName) => record(() => stalledTotal.add(1, { queue: queueName })),
};
