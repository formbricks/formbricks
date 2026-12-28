import { describe, expect, test, vi } from "vitest";
import {
  mockDebug,
  mockError,
  mockGetJobsWorkerBootstrapConfig,
  mockJobsWorkerMetricHooks,
  mockObserveAuthzedOutboxHealth,
  mockObserveJobsQueueStatus,
  mockProcessFeedbackSourceImportJob,
  mockProcessResponsePipelineJob,
  mockProcessSurveySchedulingJob,
  mockProcessTwoFactorSessionRevocationJob,
  mockProcessUsageTelemetryJob,
  mockProcessWorkflowRunJob,
  mockProcessWorkflowRunReconcileJob,
  mockStartAuthzedOutboxSafetyNet,
  mockStartJobsRuntime,
  mockStopAuthzedOutboxSafetyNet,
  mockUpsertSurveyScheduling,
  mockWarn,
  registerJobTestHooks,
} from "./instrumentation-jobs.test-fixture";

describe("instrumentation-jobs", () => {
  registerJobTestHooks();

  const SLOW = { timeout: 15_000 };

  /**
   * Keying the registrations by `TRecurringJobKey` forces an entry to exist for every declared job, but
   * not that the entry holds *that* job's handle — a mispairing type-checks. It would be worse than a
   * swap: both entries would upsert the same scheduler, so one job's schedule is never registered and
   * its handler binds to the wrong name.
   */
  test("each recurring registration is paired with its own job handle", async () => {
    const { RECURRING_JOB_REGISTRATIONS_BY_KEY } = await import("@/lib/jobs/recurring-registrations");
    const { recurringJobs } = await import("@formbricks/jobs");

    for (const [key, registration] of Object.entries(RECURRING_JOB_REGISTRATIONS_BY_KEY)) {
      expect(registration.job, `registration "${key}" holds another job's handle`).toBe(
        recurringJobs[key as keyof typeof recurringJobs]
      );
    }
  });

  test("skips worker startup when disabled", SLOW, async () => {
    mockGetJobsWorkerBootstrapConfig.mockReturnValue({
      enabled: false,
      runtimeOptions: null,
    });

    const { registerJobsWorker } = await import("./instrumentation-jobs");
    const result = await registerJobsWorker();

    expect(result).toBeNull();
    expect(mockStartJobsRuntime).not.toHaveBeenCalled();
    expect(mockUpsertSurveyScheduling).not.toHaveBeenCalled();
    expect(mockObserveAuthzedOutboxHealth).not.toHaveBeenCalled();
    // A process without the jobs runtime reports no queue status.
    expect(mockObserveJobsQueueStatus).not.toHaveBeenCalled();
    expect(mockStartAuthzedOutboxSafetyNet).not.toHaveBeenCalled();
    expect(mockDebug).toHaveBeenCalledWith("BullMQ worker startup skipped");
  });

  test("starts the worker once and registers handlers", SLOW, async () => {
    const mockRuntime = {
      close: vi.fn().mockResolvedValue(undefined),
    };
    const mockExistingOverride = vi.fn();

    mockGetJobsWorkerBootstrapConfig.mockReturnValue({
      enabled: true,
      runtimeOptions: {
        concurrency: 4,
        jobHandlerOverrides: {
          "test-log.process": mockExistingOverride,
        },
        redisUrl: "redis://localhost:6379",
        workerCount: 2,
      },
    });

    mockStartJobsRuntime.mockResolvedValue(mockRuntime);
    const { registerJobsWorker } = await import("./instrumentation-jobs");
    const first = await registerJobsWorker();
    const second = await registerJobsWorker();

    expect(first).toBe(mockRuntime);
    expect(second).toBe(mockRuntime);
    expect(mockStartJobsRuntime).toHaveBeenCalledTimes(1);
    expect(mockStartJobsRuntime).toHaveBeenCalledWith({
      manageSignals: true,
      isStopping: expect.any(Function),
      concurrency: 4,
      jobHandlerOverrides: {
        "attachment-export.process": expect.any(Function),
        "attachment-export.reconcile": expect.any(Function),
        "authzed-projection.deliver": expect.any(Function),
        "taxonomy-context.deliver": expect.any(Function),
        "authzed-reconciliation.audit": expect.any(Function),
        "authzed-survey.audit": expect.any(Function),
        "creative-stats.flush": expect.any(Function),
        "data-retention.sweep": expect.any(Function),
        "deletion-cleanup.drain": expect.any(Function),
        "email-audit.maintain": expect.any(Function),
        "feedback-source-import.process": expect.any(Function),
        "oauth-client.cleanup": expect.any(Function),
        "response-pipeline.process": expect.any(Function),
        "survey-scheduling.reconcile": expect.any(Function),
        "survey-archive-purge.process": expect.any(Function),
        "two-factor-session-revocation.process": expect.any(Function),
        "webhook-delivery.process": expect.any(Function),
        "workflow-http-request.deliver": expect.any(Function),
        "workflow-run.process": expect.any(Function),
        "test-log.process": mockExistingOverride,
        "usage-telemetry.process": expect.any(Function),
        "workflow-run.reconcile": expect.any(Function),
        "workflow-run.retention": expect.any(Function),
        "workflow-schedule.tick": expect.any(Function),
        "workflows-usage.snapshot": expect.any(Function),
      },
      redisUrl: "redis://localhost:6379",
      workerCount: 2,
      workerEventHooks: mockJobsWorkerMetricHooks,
    });
    const overrides:
      | Record<string, ((data: unknown, context: unknown) => Promise<unknown>) | undefined>
      | undefined = mockStartJobsRuntime.mock.calls[0]?.[0]?.jobHandlerOverrides;
    const responsePipelineOverride = overrides?.["response-pipeline.process"];
    const surveySchedulingOverride = overrides?.["survey-scheduling.reconcile"];
    const workflowRunOverride = overrides?.["workflow-run.process"];

    await responsePipelineOverride?.(
      {
        workspaceId: "ws_123",
        event: "responseCreated",
        response: { id: "res_123" },
        surveyId: "survey_123",
      },
      {
        attempt: 1,
        jobId: "job_123",
        jobName: "response-pipeline.process",
        maxAttempts: 3,
        queueName: "background-jobs",
      }
    );
    await surveySchedulingOverride?.(
      {
        scope: "global",
      },
      {
        attempt: 1,
        jobId: "job_456",
        jobName: "survey-scheduling.reconcile",
        maxAttempts: 3,
        queueName: "background-jobs",
      }
    );
    await workflowRunOverride?.(
      {
        workflowRunId: "run_123",
        workflowId: "wf_123",
        workspaceId: "ws_123",
      },
      {
        attempt: 1,
        jobId: "job_789",
        jobName: "workflow-run.process",
        maxAttempts: 3,
        queueName: "background-jobs",
      }
    );

    expect(mockProcessResponsePipelineJob).toHaveBeenCalledWith(
      {
        workspaceId: "ws_123",
        event: "responseCreated",
        response: { id: "res_123" },
        surveyId: "survey_123",
      },
      {
        attempt: 1,
        jobId: "job_123",
        jobName: "response-pipeline.process",
        maxAttempts: 3,
        queueName: "background-jobs",
      }
    );
    expect(mockProcessSurveySchedulingJob).toHaveBeenCalledWith(
      {
        scope: "global",
      },
      {
        attempt: 1,
        jobId: "job_456",
        jobName: "survey-scheduling.reconcile",
        maxAttempts: 3,
        queueName: "background-jobs",
      }
    );

    const usageTelemetryOverride = overrides?.["usage-telemetry.process"];
    await usageTelemetryOverride?.(
      { scope: "global" },
      {
        attempt: 1,
        jobId: "job_101",
        jobName: "usage-telemetry.process",
        maxAttempts: 3,
        queueName: "background-jobs",
      }
    );
    expect(mockProcessUsageTelemetryJob).toHaveBeenCalledWith(
      { scope: "global" },
      {
        attempt: 1,
        jobId: "job_101",
        jobName: "usage-telemetry.process",
        maxAttempts: 3,
        queueName: "background-jobs",
      }
    );

    const workflowRunReconcileOverride = overrides?.["workflow-run.reconcile"];
    await workflowRunReconcileOverride?.(
      { scope: "global" },
      {
        attempt: 1,
        jobId: "job_789",
        jobName: "workflow-run.reconcile",
        maxAttempts: 3,
        queueName: "background-jobs",
      }
    );
    expect(mockProcessWorkflowRunJob).toHaveBeenCalledWith(
      {
        workflowRunId: "run_123",
        workflowId: "wf_123",
        workspaceId: "ws_123",
      },
      {
        attempt: 1,
        jobId: "job_789",
        jobName: "workflow-run.process",
        maxAttempts: 3,
        queueName: "background-jobs",
      }
    );
    expect(mockProcessWorkflowRunReconcileJob).toHaveBeenCalledWith(
      { scope: "global" },
      {
        attempt: 1,
        jobId: "job_789",
        jobName: "workflow-run.reconcile",
        maxAttempts: 3,
        queueName: "background-jobs",
      }
    );

    const revocation = {
      userId: "user_123",
      cutoff: "2026-12-03T12:00:00.000Z",
      keepSessionTokenHash: "a".repeat(64),
    };
    const revocationContext = {
      attempt: 2,
      jobId: "job_2fa",
      jobName: "two-factor-session-revocation.process",
      maxAttempts: 5,
      queueName: "background-jobs",
    };
    await overrides?.["two-factor-session-revocation.process"]?.(revocation, revocationContext);
    expect(mockProcessTwoFactorSessionRevocationJob).toHaveBeenCalledWith(revocation, revocationContext);

    const historicalImport = {
      configRevision: "a".repeat(64),
      feedbackSourceId: "fs_123",
      surveyId: "survey_123",
      workspaceId: "ws_123",
    };
    const importContext = {
      attempt: 1,
      jobId: "job_import",
      jobName: "feedback-source-import.process",
      maxAttempts: 3,
      queueName: "background-jobs",
    };
    mockProcessFeedbackSourceImportJob.mockResolvedValueOnce({ putBack: "front" });
    await expect(
      overrides?.["feedback-source-import.process"]?.(historicalImport, importContext)
    ).resolves.toEqual({ putBack: "front" });
    expect(mockProcessFeedbackSourceImportJob).toHaveBeenCalledWith(historicalImport, importContext);
  });

  test("reuses the in-flight startup promise", SLOW, async () => {
    const mockRuntime = {
      close: vi.fn().mockResolvedValue(undefined),
    };

    mockGetJobsWorkerBootstrapConfig.mockReturnValue({
      enabled: true,
      runtimeOptions: {
        concurrency: 2,
        redisUrl: "redis://localhost:6379",
        workerCount: 1,
      },
    });

    let resolveRuntime: ((value: typeof mockRuntime) => void) | undefined;
    mockStartJobsRuntime.mockReturnValue(
      new Promise((resolve) => {
        resolveRuntime = resolve;
      })
    );
    const { registerJobsWorker } = await import("./instrumentation-jobs");
    const firstPromise = registerJobsWorker();
    const secondPromise = registerJobsWorker();

    expect(mockStartJobsRuntime).toHaveBeenCalledTimes(1);

    resolveRuntime?.(mockRuntime);

    await expect(firstPromise).resolves.toBe(mockRuntime);
    await expect(secondPromise).resolves.toBe(mockRuntime);
  });

  test(
    "reports queue status from the runtime's queues once it has started, and nothing before",
    SLOW,
    async () => {
      const queues = { "workflow-runs": {} };
      let resolveRuntime: ((runtime: unknown) => void) | undefined;
      mockGetJobsWorkerBootstrapConfig.mockReturnValue({
        enabled: true,
        runtimeOptions: { concurrency: 1, redisUrl: "redis://localhost:6379", workerCount: 1 },
      });
      mockStartJobsRuntime.mockReturnValue(
        new Promise((resolve) => {
          resolveRuntime = resolve;
        })
      );

      const { registerJobsWorker } = await import("./instrumentation-jobs");
      const starting = registerJobsWorker();

      expect(mockObserveJobsQueueStatus).toHaveBeenCalledTimes(1);
      const getQueues = mockObserveJobsQueueStatus.mock.calls[0][0] as () => unknown;
      expect(getQueues()).toBeUndefined();

      resolveRuntime?.({ close: vi.fn().mockResolvedValue(undefined), queues });
      await starting;

      expect(getQueues()).toBe(queues);
    }
  );

  test("logs and rethrows startup failures", SLOW, async () => {
    const startupError = new Error("startup failed");

    mockGetJobsWorkerBootstrapConfig.mockReturnValue({
      enabled: true,
      runtimeOptions: {
        concurrency: 1,
        redisUrl: "redis://localhost:6379",
        workerCount: 1,
      },
    });

    mockStartJobsRuntime.mockRejectedValue(startupError);

    const { registerJobsWorker } = await import("./instrumentation-jobs");

    await expect(registerJobsWorker()).rejects.toThrow("startup failed");
    expect(mockError).toHaveBeenCalledWith(
      { err: { errName: "Error", errStack: expect.any(String) } },
      "BullMQ worker registration failed"
    );
    expect(mockWarn).toHaveBeenCalledWith(
      { retryDelayMs: 30_000 },
      "BullMQ worker registration retry scheduled"
    );
    // Outbox health keeps reporting from PostgreSQL even though the runtime never reached Redis
    // (ENG-3764): a Redis outage is one of the ways delivery stops.
    expect(mockObserveAuthzedOutboxHealth).toHaveBeenCalled();
    // So does delivery: the safety net drains the outbox from PostgreSQL while Redis is unreachable,
    // and stops taking work once the server starts draining.
    expect(mockStartAuthzedOutboxSafetyNet).toHaveBeenCalledTimes(1);
    const shouldRun = mockStartAuthzedOutboxSafetyNet.mock.calls[0][0] as () => boolean;
    expect(shouldRun()).toBe(true);
    const lifecycleGlobal = globalThis as { formbricksServerLifecycle?: { draining: boolean } };
    lifecycleGlobal.formbricksServerLifecycle = { draining: true };
    try {
      expect(shouldRun()).toBe(false);
    } finally {
      delete lifecycleGlobal.formbricksServerLifecycle;
    }
  });

  test("retries worker startup after a transient failure", SLOW, async () => {
    const startupError = new Error("startup failed");
    const recoveredRuntime = {
      close: vi.fn().mockResolvedValue(undefined),
    };

    mockGetJobsWorkerBootstrapConfig.mockReturnValue({
      enabled: true,
      runtimeOptions: {
        concurrency: 1,
        redisUrl: "redis://localhost:6379",
        workerCount: 1,
      },
    });

    mockStartJobsRuntime.mockRejectedValueOnce(startupError).mockResolvedValueOnce(recoveredRuntime);
    const { registerJobsWorker } = await import("./instrumentation-jobs");

    await expect(registerJobsWorker()).rejects.toThrow("startup failed");

    await vi.advanceTimersByTimeAsync(30_000);

    expect(mockStartJobsRuntime).toHaveBeenCalledTimes(2);
    await expect(registerJobsWorker()).resolves.toBe(recoveredRuntime);
  });

  test("clears registration state even when reset close fails", SLOW, async () => {
    const failingRuntime = {
      close: vi.fn().mockRejectedValue(new Error("close failed")),
    };
    const nextRuntime = {
      close: vi.fn().mockResolvedValue(undefined),
    };

    mockGetJobsWorkerBootstrapConfig.mockReturnValue({
      enabled: true,
      runtimeOptions: {
        concurrency: 1,
        redisUrl: "redis://localhost:6379",
        workerCount: 1,
      },
    });

    mockStartJobsRuntime.mockResolvedValueOnce(failingRuntime).mockResolvedValueOnce(nextRuntime);
    const { registerJobsWorker, resetJobsWorkerRegistrationForTests } =
      await import("./instrumentation-jobs");

    await expect(registerJobsWorker()).resolves.toBe(failingRuntime);
    // The reset waits for the safety net to stop, so a drain it started cannot outlive the test.
    let releaseSafetyNet!: () => void;
    mockStopAuthzedOutboxSafetyNet.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        releaseSafetyNet = resolve;
      })
    );
    let reset = false;
    const resetting = resetJobsWorkerRegistrationForTests().then(() => {
      reset = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(mockStopAuthzedOutboxSafetyNet).toHaveBeenCalledOnce();
    expect(reset).toBe(false);
    releaseSafetyNet();
    await resetting;
    await expect(registerJobsWorker()).resolves.toBe(nextRuntime);

    expect(mockStartJobsRuntime).toHaveBeenCalledTimes(2);
    expect(mockError).toHaveBeenCalledWith(
      { err: { errName: "Error", errStack: expect.any(String) } },
      "BullMQ worker test reset close failed"
    );
  });
});
