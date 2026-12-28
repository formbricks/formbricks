import { Queue } from "bullmq";
import { describe, expect, test, vi } from "vitest";
import {
  ATTACHMENT_EXPORT_JOB_OPTIONS,
  ATTACHMENT_EXPORT_QUEUE_NAME,
  AUTHZED_PROJECTION_QUEUE_NAME,
  AUTHZED_RECONCILIATION_QUEUE_NAME,
  DATA_RETENTION_QUEUE_NAME,
  JOBS_DEFAULT_JOB_OPTIONS,
  JOBS_PREFIX,
  JOBS_QUEUE_NAME,
  JOBS_QUEUE_NAMES,
  JOB_NAMES,
  TAXONOMY_CONTEXT_QUEUE_NAME,
  WEBHOOK_DELIVERY_JOB_OPTIONS,
  WORKFLOW_RUNS_QUEUE_NAME,
} from "./constants";
import { backgroundJobDefinitions } from "./definitions";
import {
  createJobsQueue,
  enqueueAttachmentExportJob,
  enqueueFeedbackSourceImportJob,
  enqueueResponsePipelineJob,
  enqueueTestLogJob,
  enqueueTwoFactorSessionRevocationJob,
  enqueueWebhookDeliveryJob,
  enqueueWorkflowRunJob,
  getBackgroundJobProducer,
  getJobsQueue,
  resetJobsQueueFactory,
  scheduleTestLogJobAt,
} from "./queue";
import {
  mockCloseRedisConnection,
  mockConnection,
  mockLoggerError,
  mockQueueAdd,
  mockQueueClose,
  mockQueueOn,
  mockQueueWaitUntilReady,
  queueNamesOf,
  registerJobTestHooks,
  responsePipelineJobData,
  webhookDeliveryJobData,
  workflowRunJobData,
} from "./queue.test-fixture";

describe("@formbricks/jobs queue helpers", () => {
  registerJobTestHooks();

  test("creates the shared queue with the expected defaults", () => {
    createJobsQueue({ connection: mockConnection });

    expect(Queue).toHaveBeenCalledWith(
      JOBS_QUEUE_NAME,
      expect.objectContaining({
        connection: mockConnection,
        defaultJobOptions: JOBS_DEFAULT_JOB_OPTIONS,
        prefix: JOBS_PREFIX,
      })
    );
  });

  test("uses a Redis Cluster hash-tagged prefix for BullMQ keys", () => {
    expect(JOBS_PREFIX).toBe("{formbricks:jobs}");
  });

  // An unhandled 'error' event on the queue would otherwise take the process down.
  test("logs queue errors instead of leaving the event unhandled", () => {
    createJobsQueue({ connection: mockConnection });

    expect(mockQueueOn).toHaveBeenCalledWith("error", expect.any(Function));

    const errorListener = mockQueueOn.mock.calls.find((call) => call[0] === "error")?.[1] as (
      error: Error
    ) => void;
    const queueError = new Error("queue exploded");
    errorListener(queueError);

    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        errName: "Error",
        errStack: expect.any(String) as string,
        queueName: JOBS_QUEUE_NAME,
      }),
      "BullMQ queue error"
    );
  });

  test("rethrows enqueue failures without logging the job payload echoed by Redis", async () => {
    const failure = new Error("cannot enqueue private payload");
    mockQueueAdd.mockRejectedValueOnce(failure);

    await expect(enqueueTestLogJob({ message: "private payload" })).rejects.toBe(failure);

    expect(mockLoggerError).toHaveBeenCalledWith(
      {
        jobName: JOB_NAMES.testLog,
        errName: "Error",
        errStack: expect.not.stringContaining("private payload") as string,
      },
      "Failed to enqueue BullMQ test log job"
    );
  });

  test("memoizes the producer queue", async () => {
    const first = await getJobsQueue();
    const second = await getJobsQueue();

    expect(first.queue).toBe(second.queue);
    // One Queue per known queue name, created once.
    expect(Queue).toHaveBeenCalledTimes(JOBS_QUEUE_NAMES.length);
  });

  test("creates one producer queue per queue name on a single shared connection", async () => {
    const defaultQueue = await getJobsQueue();
    const dedicatedQueue = await getJobsQueue(AUTHZED_PROJECTION_QUEUE_NAME);

    expect(defaultQueue.queue.name).toBe(JOBS_QUEUE_NAME);
    expect(dedicatedQueue.queue.name).toBe(AUTHZED_PROJECTION_QUEUE_NAME);
    expect(dedicatedQueue.connection).toBe(defaultQueue.connection);
    expect(Queue).toHaveBeenCalledWith(
      AUTHZED_PROJECTION_QUEUE_NAME,
      expect.objectContaining({
        connection: mockConnection,
        defaultJobOptions: JOBS_DEFAULT_JOB_OPTIONS,
        prefix: JOBS_PREFIX,
      })
    );
  });

  // A delivery queued behind a long sweep makes every authorization check fail closed, and the sweeps
  // themselves would hold up every default-queue job, so this pins the routing of every job: those have
  // queues of their own, everything else shares the default one.
  test("routes AuthZed delivery, the AuthZed audits, the data retention sweep, attachment exports and workflow runs to their own queues, and only them", () => {
    const queueNameByJob = Object.fromEntries(
      Object.values(backgroundJobDefinitions).map((definition) => [definition.name, definition.queueName])
    );
    const dedicated: Record<string, string> = {
      [JOB_NAMES.taxonomyContextDelivery]: TAXONOMY_CONTEXT_QUEUE_NAME,
      [JOB_NAMES.authzedProjectionDelivery]: AUTHZED_PROJECTION_QUEUE_NAME,
      [JOB_NAMES.authzedReconciliationAudit]: AUTHZED_RECONCILIATION_QUEUE_NAME,
      [JOB_NAMES.authzedSurveyAudit]: AUTHZED_RECONCILIATION_QUEUE_NAME,
      [JOB_NAMES.dataRetentionSweep]: DATA_RETENTION_QUEUE_NAME,
      [JOB_NAMES.attachmentExport]: ATTACHMENT_EXPORT_QUEUE_NAME,
      [JOB_NAMES.workflowRun]: WORKFLOW_RUNS_QUEUE_NAME,
      [JOB_NAMES.workflowHttpRequestDelivery]: WORKFLOW_RUNS_QUEUE_NAME,
    };

    for (const [jobName, queueName] of Object.entries(queueNameByJob)) {
      expect(queueName, jobName).toBe(dedicated[jobName] ?? JOBS_QUEUE_NAME);
    }
  });

  test("enqueues the test log job with the shared queue", async () => {
    const mockJob = { id: "job-1" };
    mockQueueAdd.mockResolvedValue(mockJob);

    const job = await enqueueTestLogJob({ message: "hello world" });

    expect(job).toBe(mockJob);
    expect(mockQueueAdd).toHaveBeenCalledWith(JOB_NAMES.testLog, { message: "hello world" }, undefined);
    expect(queueNamesOf(mockQueueAdd)).toEqual([JOBS_QUEUE_NAME]);
  });

  test("enqueues the response pipeline job with the shared queue", async () => {
    const mockJob = { id: "job-response-1" };
    mockQueueAdd.mockResolvedValue(mockJob);

    const job = await enqueueResponsePipelineJob(responsePipelineJobData);

    expect(job).toBe(mockJob);
    expect(mockQueueAdd).toHaveBeenCalledWith(JOB_NAMES.responsePipeline, responsePipelineJobData, undefined);
  });

  test("deduplicates pending feedback imports per source, survey and configuration while keeping the queue's job id", async () => {
    const data = {
      configRevision: "a".repeat(64),
      feedbackSourceId: "clsrc11111111111111111111",
      surveyId: "clsurv1111111111111111111",
      workspaceId: "clwork1111111111111111111",
    };
    mockQueueAdd.mockResolvedValue({
      id: "42",
      name: JOB_NAMES.feedbackSourceImport,
      queueName: JOBS_QUEUE_NAME,
    });

    const job = await enqueueFeedbackSourceImportJob(data);

    expect(job.jobId).toBe("42");
    expect(mockQueueAdd).toHaveBeenCalledWith(JOB_NAMES.feedbackSourceImport, data, {
      deduplication: {
        id: `feedback-source-import-${data.feedbackSourceId}-${data.surveyId}-${data.configRevision}`,
      },
    });
  });

  test("enqueues the workflow run job with a deterministic jobId and the shared retry policy", async () => {
    const mockJob = { id: "job-workflow-run-1" };
    mockQueueAdd.mockResolvedValue(mockJob);

    const job = await enqueueWorkflowRunJob(workflowRunJobData, { jobId: workflowRunJobData.workflowRunId });

    expect(job).toBe(mockJob);
    // No per-job attempts override: the job inherits attempts + backoff from the queue's
    // defaultJobOptions (retries are safe now that execution is idempotent per step — ENG-1228).
    expect(mockQueueAdd).toHaveBeenCalledWith(JOB_NAMES.workflowRun, workflowRunJobData, {
      jobId: workflowRunJobData.workflowRunId,
    });
  });

  test("enqueues an attachment export on its own queue with a short retry budget and the caller's jobId", async () => {
    const data = {
      attachmentExportId: "cm8cmpnjj000108jfdr9exp01",
      workspaceId: "cm8cmpnjj000108jfdr9wks01",
      dispatchCount: 0,
    };
    mockQueueAdd.mockResolvedValue({ id: "cm8cmpnjj000108jfdr9exp01-0" });

    await enqueueAttachmentExportJob(data, { jobId: "cm8cmpnjj000108jfdr9exp01-0" });

    expect(queueNamesOf(mockQueueAdd)).toEqual([ATTACHMENT_EXPORT_QUEUE_NAME]);
    // A retry rebuilds the whole archive, so the budget is below the shared default.
    expect(mockQueueAdd).toHaveBeenCalledWith(JOB_NAMES.attachmentExport, data, {
      attempts: 2,
      backoff: { type: "fixed", delay: 30_000 },
      jobId: "cm8cmpnjj000108jfdr9exp01-0",
    });
    expect(ATTACHMENT_EXPORT_JOB_OPTIONS.attempts).toBeLessThan(JOBS_DEFAULT_JOB_OPTIONS.attempts);
  });

  test("rejects an attachment export payload without valid ids before enqueueing", async () => {
    await expect(
      enqueueAttachmentExportJob(
        { attachmentExportId: "not a cuid", workspaceId: "ws", dispatchCount: 0 },
        { jobId: "x" }
      )
    ).rejects.toThrow(/attachmentExportId/);
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  test("enqueues a two-factor sign-out retry with bounded backoff and an id per user and change", async () => {
    const data = {
      userId: "cm8cmpnjj000108jfdr9usr01",
      sessionIds: ["session_a", "session_b"],
      keepSessionTokenHash: "a".repeat(64),
    };
    mockQueueAdd.mockResolvedValue({ id: "two-factor-sessions" });

    await enqueueTwoFactorSessionRevocationJob(data);

    const [name, payload, options] = mockQueueAdd.mock.calls[0] as [string, unknown, Record<string, unknown>];
    expect([name, payload]).toEqual([JOB_NAMES.twoFactorSessionRevocation, data]);
    expect(options).toMatchObject({ attempts: 8, backoff: { type: "exponential", delay: 10_000 } });
    expect(options.jobId).toMatch(
      /^two-factor-sessions-cm8cmpnjj000108jfdr9usr01-[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/
    );
  });

  // An id from the payload would let a later change with the same sessions reuse the id of a failed job BullMQ
  // kept, and the later job would be dropped.
  test("gives every two-factor sign-out retry an id of its own, even for the same payload", async () => {
    const data = {
      userId: "cm8cmpnjj000108jfdr9usr01",
      sessionIds: ["session_a"],
      keepSessionTokenHash: null,
    };
    mockQueueAdd.mockResolvedValue({ id: "two-factor-sessions" });

    await enqueueTwoFactorSessionRevocationJob(data);
    await enqueueTwoFactorSessionRevocationJob(data);

    const jobIds = mockQueueAdd.mock.calls.map(([, , options]) => (options as { jobId?: string }).jobId);
    expect(new Set(jobIds).size).toBe(2);
    expect(jobIds.join(" ")).not.toContain("session_a");
  });

  test("accepts a two-factor sign-out retry with no recorded sessions", async () => {
    mockQueueAdd.mockResolvedValue({ id: "two-factor-sessions" });

    await enqueueTwoFactorSessionRevocationJob({
      userId: "cm8cmpnjj000108jfdr9usr01",
      sessionIds: null,
      keepSessionTokenHash: null,
    });

    expect(mockQueueAdd).toHaveBeenCalledTimes(1);
  });

  // Someone holding the password can grow the session count; past the bound the retry still runs, for all.
  test("queues a two-factor sign-out retry past the session bound as one for every session but the kept", async () => {
    mockQueueAdd.mockResolvedValue({ id: "two-factor-sessions" });
    const data = {
      userId: "cm8cmpnjj000108jfdr9usr01",
      sessionIds: Array.from({ length: 10_001 }, (_, index) => `session_${index}`),
      keepSessionTokenHash: "a".repeat(64),
    };

    await enqueueTwoFactorSessionRevocationJob(data);

    expect(mockQueueAdd.mock.calls[0]?.[1]).toEqual({ ...data, sessionIds: null });
  });

  test("keeps a two-factor sign-out retry at the session bound as recorded", async () => {
    mockQueueAdd.mockResolvedValue({ id: "two-factor-sessions" });
    const sessionIds = Array.from({ length: 10_000 }, (_, index) => `session_${index}`);

    await enqueueTwoFactorSessionRevocationJob({
      userId: "cm8cmpnjj000108jfdr9usr01",
      sessionIds,
      keepSessionTokenHash: null,
    });

    expect(mockQueueAdd.mock.calls[0]?.[1]).toMatchObject({ sessionIds });
  });

  test("refuses a two-factor sign-out retry that carries a raw session token instead of its hash", async () => {
    await expect(
      enqueueTwoFactorSessionRevocationJob({
        userId: "cm8cmpnjj000108jfdr9usr01",
        sessionIds: ["session_a"],
        keepSessionTokenHash: "raw-session-token",
      })
    ).rejects.toThrow(/keepSessionTokenHash/);
    expect(mockQueueAdd).not.toHaveBeenCalled();
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "cm8cmpnjj000108jfdr9usr01", errName: "ZodError" }),
      "Failed to enqueue BullMQ two-factor session revocation job"
    );
    // Logged without the error itself or its message, which can echo the job's data.
    const logged: unknown = mockLoggerError.mock.calls[0]?.[0];
    expect(logged).not.toHaveProperty("err");
    expect(JSON.stringify(logged)).not.toContain("raw-session-token");
  });

  test("enqueues a webhook delivery with its own retry policy and the caller's deterministic jobId", async () => {
    const mockJob = { id: "whd-job-response-1-cm8cmpnjj000108jfdr9whk01" };
    mockQueueAdd.mockResolvedValue(mockJob);

    const job = await enqueueWebhookDeliveryJob(webhookDeliveryJobData, {
      jobId: "whd-job-response-1-cm8cmpnjj000108jfdr9whk01",
    });

    expect(job).toBe(mockJob);
    // Unlike the other one-shot jobs this one overrides the queue defaults: one endpoint's retries are
    // its own budget, and the jobId makes a pipeline retry after a partial fan-out idempotent.
    expect(mockQueueAdd).toHaveBeenCalledWith(JOB_NAMES.webhookDelivery, webhookDeliveryJobData, {
      attempts: 5,
      backoff: { type: "exponential", delay: 30_000 },
      jobId: "whd-job-response-1-cm8cmpnjj000108jfdr9whk01",
    });
    expect(WEBHOOK_DELIVERY_JOB_OPTIONS.attempts).toBeGreaterThan(JOBS_DEFAULT_JOB_OPTIONS.attempts);
  });

  test("rejects a webhook delivery payload that fails schema validation before touching the queue", async () => {
    await expect(
      enqueueWebhookDeliveryJob(
        { ...webhookDeliveryJobData, webhookMessageId: "not-a-sha256" },
        { jobId: "x" }
      )
    ).rejects.toThrow(/webhookMessageId/);

    expect(mockQueueAdd).not.toHaveBeenCalled();
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        jobName: JOB_NAMES.webhookDelivery,
        webhookId: webhookDeliveryJobData.webhookId,
        workspaceId: webhookDeliveryJobData.workspaceId,
      }),
      "Failed to enqueue BullMQ webhook delivery job"
    );
  });

  test("exposes response pipeline enqueues through the engine-neutral producer interface", async () => {
    const producer = getBackgroundJobProducer();
    mockQueueAdd.mockResolvedValue({
      id: "job-response-1",
      name: JOB_NAMES.responsePipeline,
      queueName: JOBS_QUEUE_NAME,
    });

    const job = await producer.enqueueResponsePipeline(responsePipelineJobData);

    expect(job).toEqual({
      jobId: "job-response-1",
      jobName: JOB_NAMES.responsePipeline,
      queueName: JOBS_QUEUE_NAME,
    });
  });

  test("schedules a delayed job using the runAt schedule type", async () => {
    mockQueueAdd.mockResolvedValue({ id: "job-3" });

    await scheduleTestLogJobAt(
      { runAt: new Date("2026-04-07T10:00:05.000Z") },
      { message: "hello delayed world" }
    );

    expect(mockQueueAdd).toHaveBeenCalledWith(
      JOB_NAMES.testLog,
      { message: "hello delayed world" },
      { delay: 5000 }
    );
  });

  test("rejects engine-neutral enqueues when BullMQ returns a job without an id", async () => {
    const producer = getBackgroundJobProducer();
    mockQueueAdd.mockResolvedValue({
      id: undefined,
      name: JOB_NAMES.responsePipeline,
      queueName: JOBS_QUEUE_NAME,
    });

    await expect(producer.enqueueResponsePipeline(responsePipelineJobData)).rejects.toThrow(
      "Missing BullMQ job.id in toEnqueuedJob for jobName=response-pipeline.process"
    );
  });

  test("cleans up producer resources when queue initialization fails", async () => {
    mockQueueWaitUntilReady.mockRejectedValueOnce(new Error("redis unavailable"));

    await expect(getJobsQueue()).rejects.toThrow("redis unavailable");

    // Every queue is closed, not only the one that failed to become ready.
    expect(mockQueueClose).toHaveBeenCalledTimes(JOBS_QUEUE_NAMES.length);
    expect(mockCloseRedisConnection).toHaveBeenCalledWith(mockConnection);
  });

  test("keeps cleaning up when queue shutdown fails during reset", async () => {
    await getJobsQueue();
    mockQueueClose.mockRejectedValueOnce(new Error("queue close failed"));

    await expect(resetJobsQueueFactory()).resolves.toBeUndefined();

    // The other queues and the connection are still closed after the first close fails.
    expect(mockQueueClose).toHaveBeenCalledTimes(JOBS_QUEUE_NAMES.length);
    expect(mockCloseRedisConnection).toHaveBeenCalledWith(mockConnection);
    expect(mockLoggerError).toHaveBeenCalledTimes(1);
    expect(mockLoggerError).toHaveBeenCalledWith(
      { errName: "Error", errStack: expect.any(String) as string, queueName: expect.any(String) as string },
      "Failed to close BullMQ producer queue"
    );
    const [context] = mockLoggerError.mock.calls[0] as [{ queueName: string }, string];
    expect(JOBS_QUEUE_NAMES).toContain(context.queueName);
  });

  test("resets the producer even when Redis rejects close with a non-Error value", async () => {
    await getJobsQueue();
    mockCloseRedisConnection.mockRejectedValueOnce("private connection detail");

    await expect(resetJobsQueueFactory()).resolves.toBeUndefined();

    expect(mockLoggerError).toHaveBeenCalledWith(
      { errType: "string" },
      "Failed to close BullMQ producer connection during reset"
    );
  });

  test("clears memoized state after reset so a new queue can be created", async () => {
    await getJobsQueue();

    await resetJobsQueueFactory();
    const nextQueueResult = await getJobsQueue();

    expect(nextQueueResult.queue).toBeDefined();
    expect(Queue).toHaveBeenCalledTimes(2 * JOBS_QUEUE_NAMES.length);
  });
});

vi.mock("./connection", async () => (await import("./queue.test-fixture")).connectionBoundaryMock);
vi.mock("@formbricks/logger", async () => (await import("./queue.test-fixture")).loggerBoundaryMock);
vi.mock("bullmq", async () => (await import("./queue.test-fixture")).bullmqBoundaryMock);
