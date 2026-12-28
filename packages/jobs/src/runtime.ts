import { type Job, type Queue, Worker } from "bullmq";
import type IORedis from "ioredis";
import { logger } from "@formbricks/logger";
import { loggableError } from "@formbricks/logger/loggable-error";
import { closeRedisConnection, createProducerConnection, createWorkerConnection } from "@/src/connection";
import {
  DEDICATED_JOBS_QUEUE_NAMES,
  JOBS_PREFIX,
  JOBS_QUEUE_NAME,
  type TDedicatedJobsQueueName,
  type TJobsQueueName,
  WORKFLOW_RUNS_QUEUE_NAME,
} from "@/src/constants";
import type { JobHandlerOverrides } from "@/src/contracts";
import { processJob } from "@/src/processors/registry";
import { createJobsQueues } from "@/src/queue";

const DEFAULT_WORKER_CONCURRENCY = 1;
const DEFAULT_WORKER_COUNT = 1;

/**
 * A dedicated queue serves recurring jobs that run on their own (AuthZed delivery every 5 s, the AuthZed
 * audits, the nightly data retention sweep, which can run for half an hour), so one slot per runtime is enough;
 * replicas add more. Deliberately not `concurrency`/`workerCount`: those size the
 * default queue for its own workload, and tuning them must not starve — or multiply — this one.
 */
const DEDICATED_WORKER_CONCURRENCY = 1;

/**
 * Jobs one process works on at once on `workflow-runs` when the host passes no setting (ADR 0087). Runs
 * mostly wait on the network, so a slot costs little CPU; each one does hold database connections.
 */
const DEFAULT_WORKFLOW_RUNS_CONCURRENCY = 5;

/** The queues served by one worker of their own: each dedicated queue and `workflow-runs`. */
type TSingleWorkerQueueName = TDedicatedJobsQueueName | typeof WORKFLOW_RUNS_QUEUE_NAME;

/** How many jobs the one worker of each such queue runs at once. */
const getSingleWorkerQueueConcurrency = (
  workflowRunsConcurrency: number
): Readonly<Record<TSingleWorkerQueueName, number>> =>
  ({
    ...Object.fromEntries(
      DEDICATED_JOBS_QUEUE_NAMES.map((queueName) => [queueName, DEDICATED_WORKER_CONCURRENCY])
    ),
    [WORKFLOW_RUNS_QUEUE_NAME]: workflowRunsConcurrency,
  }) as Record<TSingleWorkerQueueName, number>;

/**
 * The host's hooks on worker events, for its metrics: this package records none itself. Each gets the
 * queue the worker serves, never a job id. A hook that throws is ignored, so it can never change what
 * happens to a job.
 */
export interface JobsRuntimeWorkerEventHooks {
  /** A job attempt on `queueName` completed or failed. */
  onJobFinished?: (queueName: TJobsQueueName) => void;
  /** BullMQ found a job on `queueName` stalled: its lock expired while it was active. */
  onJobStalled?: (queueName: TJobsQueueName) => void;
}

export interface JobsRuntimeOptions {
  redisUrl: string;
  /** The embedding HTTP server owns shutdown when false. */
  manageSignals?: boolean;
  prefix?: string;
  concurrency?: number;
  workerCount?: number;
  /** Jobs this process works on at once on the `workflow-runs` queue, outside `concurrency`/`workerCount`. */
  workflowRunsConcurrency?: number;
  /**
   * The host's "this process has been told to stop" signal (the embedding HTTP server starts draining
   * before it closes the runtime). Handlers see it, or the runtime's own close, as `isStopping()`.
   */
  isStopping?: () => boolean;
  jobHandlerOverrides?: JobHandlerOverrides;
  workerEventHooks?: JobsRuntimeWorkerEventHooks;
}

export interface JobsRuntimeHandle {
  /** The default `background-jobs` queue. */
  queue: Queue;
  /** Every queue this runtime serves, keyed by name — the default one and each dedicated one. */
  queues: Readonly<Record<TJobsQueueName, Queue>>;
  /** The `workerCount` workers on the default queue, each running `concurrency` jobs at once. */
  workers: Worker[];
  /** One worker per dedicated queue, sized independently of `workerCount` and `concurrency`. */
  dedicatedWorkers: Readonly<Record<TDedicatedJobsQueueName, Worker>>;
  /** The worker on `workflow-runs`, running `workflowRunsConcurrency` jobs at once. */
  workflowRunsWorker: Worker;
  close: () => Promise<void>;
}

type TSignalHandler = () => void;

const removeProcessListener = (event: "SIGTERM" | "SIGINT", handler: TSignalHandler): void => {
  process.removeListener(event, handler);
};

const getPositiveInteger = (value: number, label: string): number => {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${label} must be a positive integer`);
  }

  return value;
};

const callHook = (hook: ((queueName: TJobsQueueName) => void) | undefined, queueName: TJobsQueueName) => {
  try {
    hook?.(queueName);
  } catch {
    // A host's telemetry never changes what happens to a job.
  }
};

/** The stalled job's name, read back by id; undefined when it is gone or Redis can't be read. */
const getJobName = async (queue: Queue | undefined, jobId: string): Promise<string | undefined> => {
  try {
    return (await queue?.getJob(jobId))?.name;
  } catch {
    return undefined;
  }
};

const registerWorkerLogging = (
  worker: Worker,
  queueName: TJobsQueueName,
  workerNumber: number,
  queue: Queue | undefined,
  hooks: JobsRuntimeWorkerEventHooks | undefined
): void => {
  worker.on("error", (error) => {
    logger.error({ ...loggableError(error), queueName, workerNumber }, "BullMQ worker error");
  });

  worker.on("failed", (job, error) => {
    logger.error(
      {
        ...loggableError(error),
        attemptsMade: job?.attemptsMade,
        jobId: job?.id,
        jobName: job?.name,
        queueName: job?.queueName,
        workerNumber,
      },
      "BullMQ job failed"
    );
    callHook(hooks?.onJobFinished, queueName);
  });

  // BullMQ moves a stalled job back to waiting (or fails it past `maxStalledCount`): its worker died or
  // blocked the event loop past the lock. The event carries only the id.
  worker.on("stalled", (jobId) => {
    callHook(hooks?.onJobStalled, queueName);
    void getJobName(queue, jobId).then((jobName) => {
      logger.warn({ jobId, jobName, queueName, workerNumber }, "BullMQ job stalled");
    });
  });

  worker.on("completed", (job) => {
    logger.debug(
      {
        attemptsMade: job.attemptsMade,
        jobId: job.id,
        jobName: job.name,
        queueName: job.queueName,
        workerNumber,
      },
      "BullMQ job completed"
    );
    callHook(hooks?.onJobFinished, queueName);
  });
};

export const startJobsRuntime = async ({
  redisUrl,
  manageSignals = true,
  prefix = JOBS_PREFIX,
  concurrency = DEFAULT_WORKER_CONCURRENCY,
  workerCount = DEFAULT_WORKER_COUNT,
  workflowRunsConcurrency = DEFAULT_WORKFLOW_RUNS_CONCURRENCY,
  isStopping: isHostStopping,
  jobHandlerOverrides,
  workerEventHooks,
}: JobsRuntimeOptions): Promise<JobsRuntimeHandle> => {
  const resolvedConcurrency = getPositiveInteger(concurrency, "BullMQ worker concurrency");
  const resolvedWorkerCount = getPositiveInteger(workerCount, "BullMQ worker count");
  const resolvedWorkflowRunsConcurrency = getPositiveInteger(
    workflowRunsConcurrency,
    "Workflow runs worker concurrency"
  );
  const producerConnection = createProducerConnection({
    redisUrl,
    connectionName: "formbricks-jobs-runtime-producer",
  });

  let queues: Readonly<Record<TJobsQueueName, Queue>> | undefined;
  const workerConnections: { connection: IORedis; connectionName: string }[] = [];
  const workers: Worker[] = [];
  const queueConcurrency = getSingleWorkerQueueConcurrency(resolvedWorkflowRunsConcurrency);
  const singleWorkerQueueNames = Object.keys(queueConcurrency) as TSingleWorkerQueueName[];
  // Partial only while starting: a startup that throws midway leaves some unset for `closeRuntime`.
  const queueWorkers: Partial<Record<TSingleWorkerQueueName, Worker>> = {};
  let closeRuntimePromise: Promise<void> | undefined;
  const isStopping = (): boolean => closeRuntimePromise !== undefined || isHostStopping?.() === true;

  const closeRuntime = async (): Promise<void> => {
    closeRuntimePromise ??= (async () => {
      removeProcessListener("SIGTERM", handleSigterm);
      removeProcessListener("SIGINT", handleSigint);

      const closeConnectionSafely = async (connection: IORedis, connectionName: string): Promise<void> => {
        try {
          await closeRedisConnection(connection);
        } catch (error) {
          logger.error(
            { ...loggableError(error), connectionName },
            "Failed to close BullMQ Redis connection cleanly"
          );
        }
      };

      const closeWorkerSafely = async (
        worker: Worker,
        queueName: TJobsQueueName,
        workerNumber: number
      ): Promise<void> => {
        try {
          await worker.close();
        } catch (error) {
          logger.error(
            { ...loggableError(error), queueName, workerNumber },
            "Failed to close BullMQ worker cleanly"
          );
        }
      };

      await Promise.all([
        ...workers.map((worker, index) => closeWorkerSafely(worker, JOBS_QUEUE_NAME, index + 1)),
        ...singleWorkerQueueNames.flatMap((queueName) => {
          const worker = queueWorkers[queueName];
          return worker ? [closeWorkerSafely(worker, queueName, 1)] : [];
        }),
      ]);

      if (queues) {
        await Promise.all(
          Object.entries(queues).map(async ([queueName, queue]) => {
            try {
              await queue.close();
            } catch (error) {
              logger.error({ ...loggableError(error), queueName }, "Failed to close BullMQ queue cleanly");
            }
          })
        );
      }

      await Promise.all([
        closeConnectionSafely(producerConnection, "producer"),
        ...workerConnections.map(({ connection, connectionName }) =>
          closeConnectionSafely(connection, connectionName)
        ),
      ]);
    })();

    await closeRuntimePromise;
  };

  const handleSigterm = (): void => {
    void closeRuntime()
      .catch((error: unknown) => {
        logger.error(loggableError(error), "BullMQ shutdown failed in closeRuntime after SIGTERM");
      })
      .finally(() => {
        process.exit(0);
      });
  };

  const handleSigint = (): void => {
    void closeRuntime()
      .catch((error: unknown) => {
        logger.error(loggableError(error), "BullMQ shutdown failed in closeRuntime after SIGINT");
      })
      .finally(() => {
        process.exit(0);
      });
  };

  const startWorker = (
    queueName: TJobsQueueName,
    workerNumber: number,
    workerConcurrency: number,
    connectionName: string
  ): Worker => {
    const connection = createWorkerConnection({
      redisUrl,
      connectionName: `formbricks-jobs-runtime-${connectionName}`,
    });
    workerConnections.push({ connection, connectionName });
    const worker: Worker = new Worker(
      queueName,
      async (job: Job, token?: string) => {
        await processJob(job, {
          handlerOverrides: jobHandlerOverrides,
          token,
          isStopping,
          // A stopping process that hands a job back must not pick it up again: pause without waiting
          // for its other active jobs, which hand theirs back at their own next step.
          onHandOver: async () => {
            await worker.pause(true);
          },
        });
      },
      {
        connection,
        concurrency: workerConcurrency,
        prefix,
      }
    );

    registerWorkerLogging(worker, queueName, workerNumber, queues?.[queueName], workerEventHooks);
    return worker;
  };

  try {
    queues = createJobsQueues({ connection: producerConnection, prefix });

    for (let workerIndex = 0; workerIndex < resolvedWorkerCount; workerIndex++) {
      const workerNumber = workerIndex + 1;
      workers.push(
        startWorker(JOBS_QUEUE_NAME, workerNumber, resolvedConcurrency, `worker-${workerNumber.toString()}`)
      );
    }

    for (const queueName of singleWorkerQueueNames) {
      queueWorkers[queueName] = startWorker(queueName, 1, queueConcurrency[queueName], `${queueName}-worker`);
    }
    // Every such queue was just given its worker.
    const startedQueueWorkers = queueWorkers as Record<TSingleWorkerQueueName, Worker>;

    await Promise.all([
      ...Object.values(queues).map((queue) => queue.waitUntilReady()),
      ...workers.map((worker) => worker.waitUntilReady()),
      ...Object.values(startedQueueWorkers).map((worker) => worker.waitUntilReady()),
    ]);

    if (manageSignals) {
      process.once("SIGTERM", handleSigterm);
      process.once("SIGINT", handleSigint);
    }

    logger.info(
      {
        dedicatedQueueNames: [...DEDICATED_JOBS_QUEUE_NAMES],
        queueName: JOBS_QUEUE_NAME,
        prefix,
        workerConcurrency: resolvedConcurrency,
        workerCount: resolvedWorkerCount,
        workflowRunsConcurrency: resolvedWorkflowRunsConcurrency,
      },
      "BullMQ runtime started"
    );

    return {
      queue: queues[JOBS_QUEUE_NAME],
      queues,
      workers,
      dedicatedWorkers: Object.fromEntries(
        DEDICATED_JOBS_QUEUE_NAMES.map((queueName) => [queueName, startedQueueWorkers[queueName]])
      ) as Record<TDedicatedJobsQueueName, Worker>,
      workflowRunsWorker: startedQueueWorkers[WORKFLOW_RUNS_QUEUE_NAME],
      close: closeRuntime,
    };
  } catch (error) {
    logger.error(
      { ...loggableError(error), queueName: JOBS_QUEUE_NAME, prefix },
      "Failed to start BullMQ runtime"
    );
    await closeRuntime();
    throw error;
  }
};
