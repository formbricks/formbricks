import {
  dedicatedQueueMock,
  mockCloseRedisConnection,
  mockCreateWorkerConnection,
  mockLogger,
  mockProcessJob,
  mockWorkerConstructor,
  queueMock,
  resetRuntimeMocks,
  retentionQueueMock,
  workerMocks,
} from "./__mocks__/runtime-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { asQueue } from "../test/boundary-mocks";
import {
  AUTHZED_PROJECTION_QUEUE_NAME,
  AUTHZED_RECONCILIATION_QUEUE_NAME,
  DATA_RETENTION_QUEUE_NAME,
  DEDICATED_JOBS_QUEUE_NAMES,
  JOBS_PREFIX,
  JOBS_QUEUE_NAME,
  JOB_NAMES,
} from "./constants";
import { startJobsRuntime } from "./runtime";

describe("@formbricks/jobs runtime", () => {
  beforeEach(resetRuntimeMocks);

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
      {
        errName: "Error",
        errStack: expect.any(String) as string,
        queueName: JOBS_QUEUE_NAME,
        workerNumber: 1,
      },
      "BullMQ worker error"
    );
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        attemptsMade: 2,
        errName: "Error",
        errStack: expect.any(String) as string,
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
      {
        errName: "Error",
        errStack: expect.any(String) as string,
        queueName: AUTHZED_PROJECTION_QUEUE_NAME,
        workerNumber: 1,
      },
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
});
