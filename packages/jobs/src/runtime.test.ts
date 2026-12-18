import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  type MockRedisConnection,
  type MockWorker,
  asQueue,
  asRedisConnection,
  asWorker,
  createMockLogger,
  createMockQueue,
  createMockRedisConnection,
  createMockWorker,
} from "../test/boundary-mocks";
import {
  AUTHZED_PROJECTION_QUEUE_NAME,
  AUTHZED_RECONCILIATION_QUEUE_NAME,
  DATA_RETENTION_QUEUE_NAME,
  DEDICATED_JOBS_QUEUE_NAMES,
  JOBS_PREFIX,
  JOBS_QUEUE_NAME,
  JOB_NAMES,
  TAXONOMY_CONTEXT_QUEUE_NAME,
  WORKFLOW_RUNS_QUEUE_NAME,
} from "./constants";
import type * as QueueModule from "./queue";
import { startJobsRuntime } from "./runtime";

type TQueueModule = typeof QueueModule;

let producerConnection = createMockRedisConnection();
let queueMock = createMockQueue();
let dedicatedQueueMock = createMockQueue();
let contextQueueMock = createMockQueue();
let retentionQueueMock = createMockQueue();
let reconciliationQueueMock = createMockQueue();
let workflowRunsQueueMock = createMockQueue();
let workerConnections: MockRedisConnection[] = [];
let workerMocks: MockWorker[] = [];

const mockLogger = createMockLogger();
const mockProcessJob = vi
  .fn<(job: unknown, handlerOverrides?: unknown) => Promise<void>>()
  .mockResolvedValue(undefined);
const mockCloseRedisConnection = vi.fn<(connection: unknown) => Promise<void>>().mockResolvedValue(undefined);
const mockCreateProducerConnection = vi.fn((_: unknown) => asRedisConnection(producerConnection));
const mockCreateWorkerConnection = vi.fn((_: unknown) => {
  const workerConnection = createMockRedisConnection();
  workerConnections.push(workerConnection);
  return asRedisConnection(workerConnection);
});
const mockCreateJobsQueues = vi.fn((_: unknown) => ({
  [JOBS_QUEUE_NAME]: asQueue(queueMock),
  [AUTHZED_PROJECTION_QUEUE_NAME]: asQueue(dedicatedQueueMock),
  [AUTHZED_RECONCILIATION_QUEUE_NAME]: asQueue(reconciliationQueueMock),
  [DATA_RETENTION_QUEUE_NAME]: asQueue(retentionQueueMock),
  [TAXONOMY_CONTEXT_QUEUE_NAME]: asQueue(contextQueueMock),
  [WORKFLOW_RUNS_QUEUE_NAME]: asQueue(workflowRunsQueueMock),
}));
const mockWorkerConstructor = vi.fn(function MockWorker(_: string, __: unknown, ___?: unknown) {
  const worker = createMockWorker();
  workerMocks.push(worker);
  return asWorker(worker);
});

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: (context: unknown, message?: string): void => {
      mockLogger.error(context, message);
    },
    info: (context: unknown, message?: string): void => {
      mockLogger.info(context, message);
    },
    warn: (context: unknown, message?: string): void => {
      mockLogger.warn(context, message);
    },
    debug: (context: unknown, message?: string): void => {
      mockLogger.debug(context, message);
    },
  },
}));

vi.mock("./connection", () => ({
  createProducerConnection: (config: unknown) => mockCreateProducerConnection(config),
  createWorkerConnection: (config: unknown) => mockCreateWorkerConnection(config),
  closeRedisConnection: (connection: unknown) => mockCloseRedisConnection(connection),
}));

vi.mock("./processors/registry", () => ({
  processJob: (job: unknown, handlerOverrides?: unknown) => mockProcessJob(job, handlerOverrides),
}));

vi.mock("./queue", async () => {
  const actual: TQueueModule = await vi.importActual("./queue");

  return {
    ...actual,
    createJobsQueues: (options: unknown) => mockCreateJobsQueues(options),
  };
});

vi.mock("bullmq", () => ({
  Queue: vi.fn(),
  Worker: function MockWorker(queueName: string, processor: unknown, options?: unknown) {
    return mockWorkerConstructor(queueName, processor, options);
  },
}));

describe("@formbricks/jobs runtime", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    producerConnection = createMockRedisConnection();
    queueMock = createMockQueue();
    dedicatedQueueMock = createMockQueue();
    contextQueueMock = createMockQueue();
    retentionQueueMock = createMockQueue();
    reconciliationQueueMock = createMockQueue();
    workflowRunsQueueMock = createMockQueue();
    workerConnections = [];
    workerMocks = [];
  });

  test("starts a worker with the expected queue, prefix, and processor bridge", async () => {
    const runtime = await startJobsRuntime({ redisUrl: "redis://localhost:6379" });

    expect(runtime.workers).toHaveLength(1);
    expect(runtime.queue).toBe(asQueue(queueMock));
    expect(mockWorkerConstructor).toHaveBeenCalledWith(
      JOBS_QUEUE_NAME,
      expect.any(Function),
      expect.objectContaining({
        concurrency: 1,
        prefix: JOBS_PREFIX,
      })
    );

    const worker = workerMocks[0];
    expect(worker.on).toHaveBeenCalledWith("error", expect.any(Function));
    expect(worker.on).toHaveBeenCalledWith("failed", expect.any(Function));
    expect(worker.on).toHaveBeenCalledWith("completed", expect.any(Function));

    const processor = mockWorkerConstructor.mock.calls[0]?.[1] as (job: unknown) => Promise<void>;
    const job = {
      attemptsMade: 1,
      id: "job-1",
      name: JOB_NAMES.testLog,
      queueName: JOBS_QUEUE_NAME,
    };
    await processor(job);

    expect(mockProcessJob).toHaveBeenCalledWith(
      job,
      expect.objectContaining({ handlerOverrides: undefined })
    );

    const registeredWorkerEvents = new Map<string, (...args: unknown[]) => void>(
      worker.on.mock.calls.map(([event, handler]) => [event, handler])
    );
    const workerError = new Error("worker error");
    const failedError = new Error("job failed");

    registeredWorkerEvents.get("error")?.(workerError);
    registeredWorkerEvents.get("failed")?.(
      {
        attemptsMade: 2,
        id: "job-2",
        name: JOB_NAMES.testLog,
        queueName: JOBS_QUEUE_NAME,
      },
      failedError
    );
    registeredWorkerEvents.get("completed")?.({
      attemptsMade: 1,
      id: "job-3",
      name: JOB_NAMES.testLog,
      queueName: JOBS_QUEUE_NAME,
    });

    expect(mockLogger.error).toHaveBeenCalledWith(
      { err: workerError, queueName: JOBS_QUEUE_NAME, workerNumber: 1 },
      "BullMQ worker error"
    );
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        attemptsMade: 2,
        err: failedError,
        jobId: "job-2",
        jobName: JOB_NAMES.testLog,
        queueName: JOBS_QUEUE_NAME,
        workerNumber: 1,
      }),
      "BullMQ job failed"
    );
    expect(mockLogger.debug).toHaveBeenCalledWith(
      {
        attemptsMade: 1,
        jobId: "job-3",
        jobName: JOB_NAMES.testLog,
        queueName: JOBS_QUEUE_NAME,
        workerNumber: 1,
      },
      "BullMQ job completed"
    );

    await runtime.close();

    expect(worker.close).toHaveBeenCalledTimes(1);
    expect(queueMock.close).toHaveBeenCalledTimes(1);
    // Producer, the default worker and one worker per dedicated queue.
    expect(mockCloseRedisConnection).toHaveBeenCalledTimes(3 + DEDICATED_JOBS_QUEUE_NAMES.length);
  });

  /**
   * The point of the dedicated queue: a sweep holding every default-queue slot for half an hour must not
   * hold AuthZed delivery with it, or every authorization check fails closed once a revocation waits
   * longer than the outbox freshness budget. So the dedicated worker exists whatever the default queue is
   * tuned to, and its own size never follows that tuning.
   */
  test.each([
    { concurrency: undefined, workerCount: undefined },
    { concurrency: 8, workerCount: 3 },
  ])(
    "starts exactly one dedicated AuthZed projection worker (concurrency $concurrency, workers $workerCount)",
    async ({ concurrency, workerCount }) => {
      const runtime = await startJobsRuntime({
        redisUrl: "redis://localhost:6379",
        concurrency,
        workerCount,
      });

      const dedicatedWorkerCalls = mockWorkerConstructor.mock.calls.filter(
        ([queueName]) => queueName === AUTHZED_PROJECTION_QUEUE_NAME
      );
      expect(dedicatedWorkerCalls).toHaveLength(1);
      expect(dedicatedWorkerCalls[0]?.[2]).toEqual(
        expect.objectContaining({ concurrency: 1, prefix: JOBS_PREFIX })
      );
      expect(runtime.workers).toHaveLength(workerCount ?? 1);
      expect(runtime.workers).not.toContain(runtime.dedicatedWorkers[AUTHZED_PROJECTION_QUEUE_NAME]);
      expect(runtime.queues[AUTHZED_PROJECTION_QUEUE_NAME]).toBe(asQueue(dedicatedQueueMock));
      expect(mockCreateWorkerConnection).toHaveBeenCalledWith(
        expect.objectContaining({ connectionName: "formbricks-jobs-runtime-authzed-projection-worker" })
      );
      expect(mockLogger.info).toHaveBeenCalledWith(
        expect.objectContaining({ dedicatedQueueNames: [...DEDICATED_JOBS_QUEUE_NAMES] }),
        "BullMQ runtime started"
      );
      // The data retention sweep's queue gets its own single worker the same way.
      const retentionWorkerCalls = mockWorkerConstructor.mock.calls.filter(
        ([queueName]) => queueName === DATA_RETENTION_QUEUE_NAME
      );
      expect(retentionWorkerCalls).toHaveLength(1);
      expect(retentionWorkerCalls[0]?.[2]).toEqual(expect.objectContaining({ concurrency: 1 }));
      expect(runtime.queues[DATA_RETENTION_QUEUE_NAME]).toBe(asQueue(retentionQueueMock));
      // And so does the AuthZed audits' queue, whatever the default queue is tuned to.
      const reconciliationWorkerCalls = mockWorkerConstructor.mock.calls.filter(
        ([queueName]) => queueName === AUTHZED_RECONCILIATION_QUEUE_NAME
      );
      expect(reconciliationWorkerCalls).toHaveLength(1);
      expect(reconciliationWorkerCalls[0]?.[2]).toEqual(expect.objectContaining({ concurrency: 1 }));

      await runtime.close();

      const dedicatedWorker = workerMocks[mockWorkerConstructor.mock.calls.indexOf(dedicatedWorkerCalls[0])];
      expect(dedicatedWorker.close).toHaveBeenCalledTimes(1);
      expect(dedicatedQueueMock.close).toHaveBeenCalledTimes(1);
      expect(retentionQueueMock.close).toHaveBeenCalledTimes(1);
      expect(mockCloseRedisConnection).toHaveBeenCalledTimes(
        (workerCount ?? 1) + 2 + DEDICATED_JOBS_QUEUE_NAMES.length
      );
    }
  );

  test("routes dedicated-queue jobs through the same processor bridge and logs them by queue", async () => {
    const overrideHandler = vi.fn().mockResolvedValue(undefined);
    const runtime = await startJobsRuntime({
      redisUrl: "redis://localhost:6379",
      jobHandlerOverrides: { [JOB_NAMES.authzedProjectionDelivery]: overrideHandler },
    });

    const dedicatedCallIndex = mockWorkerConstructor.mock.calls.findIndex(
      ([queueName]) => queueName === AUTHZED_PROJECTION_QUEUE_NAME
    );
    const processor = mockWorkerConstructor.mock.calls[dedicatedCallIndex]?.[1] as (
      job: unknown
    ) => Promise<void>;
    const job = {
      attemptsMade: 0,
      id: "job-delivery",
      name: JOB_NAMES.authzedProjectionDelivery,
      queueName: AUTHZED_PROJECTION_QUEUE_NAME,
    };
    await processor(job);

    expect(mockProcessJob).toHaveBeenCalledWith(
      job,
      expect.objectContaining({
        handlerOverrides: { [JOB_NAMES.authzedProjectionDelivery]: overrideHandler },
      })
    );

    const dedicatedWorker = workerMocks[dedicatedCallIndex];
    const workerErrorHandler = dedicatedWorker.on.mock.calls.find(([event]) => event === "error")?.[1];
    const workerError = new Error("dedicated worker error");
    workerErrorHandler?.(workerError);

    expect(mockLogger.error).toHaveBeenCalledWith(
      { err: workerError, queueName: AUTHZED_PROJECTION_QUEUE_NAME, workerNumber: 1 },
      "BullMQ worker error"
    );

    await runtime.close();
  });

  test("starts multiple workers when configured", async () => {
    const runtime = await startJobsRuntime({
      redisUrl: "redis://localhost:6379",
      concurrency: 4,
      workerCount: 2,
    });

    expect(runtime.workers).toHaveLength(2);
    // Two on the default queue, one per dedicated queue and the workflow-runs worker.
    expect(mockWorkerConstructor).toHaveBeenCalledTimes(3 + DEDICATED_JOBS_QUEUE_NAMES.length);
    expect(mockWorkerConstructor).toHaveBeenNthCalledWith(
      1,
      JOBS_QUEUE_NAME,
      expect.any(Function),
      expect.objectContaining({
        concurrency: 4,
        prefix: JOBS_PREFIX,
      })
    );
    expect(mockWorkerConstructor).toHaveBeenNthCalledWith(
      2,
      JOBS_QUEUE_NAME,
      expect.any(Function),
      expect.objectContaining({
        concurrency: 4,
        prefix: JOBS_PREFIX,
      })
    );

    await runtime.close();

    expect(workerMocks[0]?.close).toHaveBeenCalledTimes(1);
    expect(workerMocks[1]?.close).toHaveBeenCalledTimes(1);
  });

  test("passes handler overrides into the processor bridge", async () => {
    const overrideHandler = vi.fn().mockResolvedValue(undefined);
    const runtime = await startJobsRuntime({
      redisUrl: "redis://localhost:6379",
      jobHandlerOverrides: {
        [JOB_NAMES.responsePipeline]: overrideHandler,
      },
    });

    const processor = mockWorkerConstructor.mock.calls[0]?.[1] as (job: unknown) => Promise<void>;
    const job = {
      attemptsMade: 0,
      id: "job-override",
      name: JOB_NAMES.responsePipeline,
      queueName: JOBS_QUEUE_NAME,
    };

    await processor(job);

    expect(mockProcessJob).toHaveBeenCalledWith(
      job,
      expect.objectContaining({ handlerOverrides: { [JOB_NAMES.responsePipeline]: overrideHandler } })
    );

    await runtime.close();
  });

  test("starts one workflow-runs worker with its own concurrency, outside the default queue's settings", async () => {
    const runtime = await startJobsRuntime({
      redisUrl: "redis://localhost:6379",
      concurrency: 4,
      workerCount: 2,
      workflowRunsConcurrency: 7,
    });

    const calls = mockWorkerConstructor.mock.calls.filter(
      ([queueName]) => queueName === WORKFLOW_RUNS_QUEUE_NAME
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[2]).toEqual(expect.objectContaining({ concurrency: 7 }));
    expect(runtime.workers).not.toContain(runtime.workflowRunsWorker);
    const workflowRunsWorker = workerMocks[mockWorkerConstructor.mock.calls.indexOf(calls[0])];

    await runtime.close();
    expect(workflowRunsWorker.close).toHaveBeenCalledTimes(1);
  });

  describe("worker liveness (ENG-8220)", () => {
    const workflowRunsWorkerEvents = () => {
      const index = mockWorkerConstructor.mock.calls.findIndex(
        ([queueName]) => queueName === WORKFLOW_RUNS_QUEUE_NAME
      );
      return new Map<string, (...args: unknown[]) => void>(
        workerMocks[index].on.mock.calls.map(([event, handler]) => [event, handler])
      );
    };

    test("every completed or failed job reports its worker's queue to the host, never the job", async () => {
      const onJobFinished = vi.fn();
      const runtime = await startJobsRuntime({
        redisUrl: "redis://localhost:6379",
        workerEventHooks: { onJobFinished },
      });
      const events = workflowRunsWorkerEvents();

      events.get("completed")?.({
        id: "job-1",
        name: JOB_NAMES.workflowRun,
        queueName: WORKFLOW_RUNS_QUEUE_NAME,
      });
      // A failed job can arrive without its job (removed past the stalled limit): the queue still counts.
      events.get("failed")?.(undefined, new Error("boom"));

      expect(onJobFinished.mock.calls).toEqual([[WORKFLOW_RUNS_QUEUE_NAME], [WORKFLOW_RUNS_QUEUE_NAME]]);

      await runtime.close();
    });

    test("a stalled job is reported to the host and logged with its id, name and queue", async () => {
      const onJobStalled = vi.fn();
      const getJob = vi.fn().mockResolvedValue({ name: JOB_NAMES.workflowRun });
      Object.assign(workflowRunsQueueMock, { getJob });
      const runtime = await startJobsRuntime({
        redisUrl: "redis://localhost:6379",
        workerEventHooks: { onJobStalled },
      });

      workflowRunsWorkerEvents().get("stalled")?.("job-7", "active");

      expect(onJobStalled).toHaveBeenCalledWith(WORKFLOW_RUNS_QUEUE_NAME);
      expect(getJob).toHaveBeenCalledWith("job-7");
      await vi.waitFor(() => {
        expect(mockLogger.warn).toHaveBeenCalledWith(
          {
            jobId: "job-7",
            jobName: JOB_NAMES.workflowRun,
            queueName: WORKFLOW_RUNS_QUEUE_NAME,
            workerNumber: 1,
          },
          "BullMQ job stalled"
        );
      });

      await runtime.close();
    });

    test("a stalled job whose name can't be read is still logged", async () => {
      Object.assign(workflowRunsQueueMock, {
        getJob: vi.fn().mockRejectedValue(new Error("Connection is closed.")),
      });
      const runtime = await startJobsRuntime({ redisUrl: "redis://localhost:6379" });

      workflowRunsWorkerEvents().get("stalled")?.("job-8", "active");

      await vi.waitFor(() => {
        expect(mockLogger.warn).toHaveBeenCalledWith(
          { jobId: "job-8", jobName: undefined, queueName: WORKFLOW_RUNS_QUEUE_NAME, workerNumber: 1 },
          "BullMQ job stalled"
        );
      });

      await runtime.close();
    });

    test("a hook that throws never reaches the worker", async () => {
      const throwing = vi.fn(() => {
        throw new Error("exporter down");
      });
      Object.assign(workflowRunsQueueMock, { getJob: vi.fn().mockResolvedValue(null) });
      const runtime = await startJobsRuntime({
        redisUrl: "redis://localhost:6379",
        workerEventHooks: { onJobFinished: throwing, onJobStalled: throwing },
      });
      const events = workflowRunsWorkerEvents();
      // Each listener must exist, or the calls below would pass without reaching a hook.
      const listener = (event: string) => {
        const handler = events.get(event);
        if (!handler) throw new Error(`no "${event}" listener`);
        return handler;
      };

      expect(() => listener("completed")({ id: "job-1", name: JOB_NAMES.workflowRun })).not.toThrow();
      expect(() => listener("failed")(undefined, new Error("boom"))).not.toThrow();
      expect(() => listener("stalled")("job-1", "active")).not.toThrow();
      // The hooks did run, and threw.
      expect(throwing).toHaveBeenCalledTimes(3);

      await runtime.close();
    });
  });

  test("rejects invalid runtime tuning values", async () => {
    await expect(startJobsRuntime({ redisUrl: "redis://localhost:6379", concurrency: 0 })).rejects.toThrow(
      "BullMQ worker concurrency must be a positive integer"
    );
    await expect(startJobsRuntime({ redisUrl: "redis://localhost:6379", workerCount: 0 })).rejects.toThrow(
      "BullMQ worker count must be a positive integer"
    );
    await expect(
      startJobsRuntime({ redisUrl: "redis://localhost:6379", workflowRunsConcurrency: 0 })
    ).rejects.toThrow("Workflow runs worker concurrency must be a positive integer");

    expect(mockWorkerConstructor).not.toHaveBeenCalled();
  });

  test("cleans up workers and connections when startup fails", async () => {
    const startupError = new Error("queue not ready");
    queueMock.waitUntilReady.mockRejectedValueOnce(startupError);

    await expect(startJobsRuntime({ redisUrl: "redis://localhost:6379", workerCount: 2 })).rejects.toThrow(
      "queue not ready"
    );

    expect(workerMocks).toHaveLength(3 + DEDICATED_JOBS_QUEUE_NAMES.length);
    for (const worker of workerMocks) {
      expect(worker.close).toHaveBeenCalledTimes(1);
    }
    expect(queueMock.close).toHaveBeenCalledTimes(1);
    expect(dedicatedQueueMock.close).toHaveBeenCalledTimes(1);
    expect(retentionQueueMock.close).toHaveBeenCalledTimes(1);
    expect(mockCloseRedisConnection).toHaveBeenCalledTimes(4 + DEDICATED_JOBS_QUEUE_NAMES.length);
    expect(mockLogger.error).toHaveBeenCalledWith(
      { err: startupError, queueName: JOBS_QUEUE_NAME, prefix: JOBS_PREFIX },
      "Failed to start BullMQ runtime"
    );
  });

  test("deduplicates concurrent close calls", async () => {
    const runtime = await startJobsRuntime({ redisUrl: "redis://localhost:6379" });

    await Promise.all([runtime.close(), runtime.close()]);

    expect(workerMocks[0]?.close).toHaveBeenCalledTimes(1);
    expect(workerMocks[1]?.close).toHaveBeenCalledTimes(1);
    expect(queueMock.close).toHaveBeenCalledTimes(1);
    expect(dedicatedQueueMock.close).toHaveBeenCalledTimes(1);
    expect(retentionQueueMock.close).toHaveBeenCalledTimes(1);
    expect(mockCloseRedisConnection).toHaveBeenCalledTimes(3 + DEDICATED_JOBS_QUEUE_NAMES.length);
  });

  test("logs signal shutdown failures", async () => {
    const processOnceSpy = vi.spyOn(process, "once");
    const processExitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    await startJobsRuntime({ redisUrl: "redis://localhost:6379" });
    const sigtermRegistration = processOnceSpy.mock.calls.find(
      (call): call is ["SIGTERM", () => void] => call[0] === "SIGTERM"
    );

    expect(sigtermRegistration).toBeDefined();

    mockCloseRedisConnection.mockRejectedValueOnce(new Error("connection close failed"));

    sigtermRegistration?.[1]();

    await vi.waitFor(() => {
      const shutdownFailureCall = mockLogger.error.mock.calls.find(
        (call) => call[1] === "Failed to close BullMQ Redis connection cleanly"
      ) as [unknown, string] | undefined;

      expect(shutdownFailureCall).toBeDefined();
      const shutdownFailureContext = shutdownFailureCall?.[0] as { err?: unknown } | undefined;
      expect(shutdownFailureContext?.err).toBeInstanceOf(Error);
    });

    expect(processExitSpy).toHaveBeenCalledWith(0);

    processExitSpy.mockRestore();
    processOnceSpy.mockRestore();
  });
});
