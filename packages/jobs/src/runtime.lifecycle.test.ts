import {
  dedicatedQueueMock,
  mockCloseRedisConnection,
  mockLogger,
  mockProcessJob,
  mockWorkerConstructor,
  queueMock,
  resetRuntimeMocks,
  retentionQueueMock,
  workerMocks,
  workflowRunsQueueMock,
} from "./__mocks__/runtime-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  DEDICATED_JOBS_QUEUE_NAMES,
  JOBS_PREFIX,
  JOBS_QUEUE_NAME,
  JOB_NAMES,
  WORKFLOW_RUNS_QUEUE_NAME,
} from "./constants";
import type { JobHandler } from "./contracts";
import { type JobsRuntimeWorkerEventHooks, startJobsRuntime } from "./runtime";

type GetJob = (jobId: string) => Promise<{ name: string } | undefined>;

describe("@formbricks/jobs runtime", () => {
  beforeEach(resetRuntimeMocks);

  test("passes handler overrides into the processor bridge", async () => {
    const overrideHandler = vi.fn<JobHandler<unknown>>().mockResolvedValue(undefined);
    const runtime = await startJobsRuntime({
      redisUrl: "redis://localhost:6379",
      jobHandlerOverrides: {
        [JOB_NAMES.responsePipeline]: overrideHandler,
      },
    });

    const processor = mockWorkerConstructor.mock.calls[0][1];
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
      const onJobFinished = vi.fn<NonNullable<JobsRuntimeWorkerEventHooks["onJobFinished"]>>();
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
      const onJobStalled = vi.fn<NonNullable<JobsRuntimeWorkerEventHooks["onJobStalled"]>>();
      const getJob = vi.fn<GetJob>().mockResolvedValue({ name: JOB_NAMES.workflowRun });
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
        getJob: vi.fn<GetJob>().mockRejectedValue(new Error("Connection is closed.")),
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
      const throwing = vi.fn<NonNullable<JobsRuntimeWorkerEventHooks["onJobFinished"]>>(() => {
        throw new Error("exporter down");
      });
      Object.assign(workflowRunsQueueMock, { getJob: vi.fn<GetJob>().mockResolvedValue(undefined) });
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
      {
        errName: "Error",
        errStack: expect.any(String) as string,
        queueName: JOBS_QUEUE_NAME,
        prefix: JOBS_PREFIX,
      },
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

  test("continues shutdown after worker and queue failures without logging their payloads", async () => {
    const runtime = await startJobsRuntime({ redisUrl: "redis://localhost:6379" });
    workerMocks[0].close.mockRejectedValueOnce(new Error("private job data"));
    queueMock.close.mockRejectedValueOnce({ message: "private queue data" });

    await runtime.close();

    expect(mockLogger.error).toHaveBeenCalledWith(
      {
        queueName: JOBS_QUEUE_NAME,
        workerNumber: 1,
        errName: "Error",
        errStack: expect.not.stringContaining("private job data") as string,
      },
      "Failed to close BullMQ worker cleanly"
    );
    expect(mockLogger.error).toHaveBeenCalledWith(
      { queueName: JOBS_QUEUE_NAME, errType: "object" },
      "Failed to close BullMQ queue cleanly"
    );
    expect(mockCloseRedisConnection).toHaveBeenCalled();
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
      expect(mockLogger.error).toHaveBeenCalledWith(
        { errName: "Error", errStack: expect.any(String) as string, connectionName: "producer" },
        "Failed to close BullMQ Redis connection cleanly"
      );
    });

    expect(processExitSpy).toHaveBeenCalledWith(0);

    processExitSpy.mockRestore();
    processOnceSpy.mockRestore();
  });
});
