import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const online = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/lib/upgrade/compatibility", () => ({ isNewReleaseWorkEnabled: async () => online.enabled }));

const mockStartJobsRuntime = vi.fn();
const mockRemoveSurveyScheduling = vi.fn();
const mockUpsertSurveyScheduling = vi.fn();
const mockRemoveSurveyArchivePurge = vi.fn();
const mockUpsertSurveyArchivePurge = vi.fn();
const mockRemoveUsageTelemetry = vi.fn();
const mockUpsertUsageTelemetry = vi.fn();
const mockRemoveWorkflowRunReconcile = vi.fn();
const mockUpsertWorkflowRunReconcile = vi.fn();
const mockUpsertWorkflowRunRetention = vi.fn();
const mockUpsertWorkflowScheduleTick = vi.fn();
const mockRemoveWorkflowsUsageSnapshot = vi.fn();
const mockUpsertWorkflowsUsageSnapshot = vi.fn();
const mockUpsertAuthzedProjectionDelivery = vi.fn();
const mockUpsertAuthzedReconciliationAudit = vi.fn();
const mockUpsertDeletionCleanupDrain = vi.fn();
const mockUpsertDataRetentionSweep = vi.fn();
const mockUpsertCreativeStatsFlush = vi.fn();
const mockUpsertEmailAuditMaintenance = vi.fn();
const mockDebug = vi.fn();
const mockError = vi.fn();
const mockWarn = vi.fn();
const mockGetJobsQueueingConfig = vi.fn();
const mockGetJobsWorkerBootstrapConfig = vi.fn();
const mockProcessResponsePipelineJob = vi.fn();
const mockProcessSurveySchedulingJob = vi.fn();
const mockProcessSurveyArchivePurgeJob = vi.fn();
const mockProcessUsageTelemetryJob = vi.fn();
const mockProcessWorkflowRunJob = vi.fn();
const mockProcessWorkflowRunReconcileJob = vi.fn();
const mockProcessWorkflowRunRetentionJob = vi.fn();
const mockProcessWorkflowScheduleTickJob = vi.fn();
const mockProcessWorkflowsUsageSnapshotJob = vi.fn();
const mockProcessAuthzedProjectionDeliveryJob = vi.fn();
const mockObserveAuthzedOutboxHealth = vi.fn();
const mockStartAuthzedOutboxSafetyNet = vi.fn();
const mockStopAuthzedOutboxSafetyNet = vi.fn();
const mockProcessAuthzedScheduledReconciliationJob = vi.fn();
const mockProcessDeletionCleanupDrainJob = vi.fn();
const mockProcessDataRetentionSweepJob = vi.fn();
const mockProcessCreativeStatsFlushJob = vi.fn();
const mockProcessEmailAuditMaintenanceJob = vi.fn();
const mockProcessTwoFactorSessionRevocationJob = vi.fn();
const TEST_TIMEOUT_MS = 15_000;

const slowTest = (name: string, fn: () => Promise<void>): void => {
  test(name, fn, TEST_TIMEOUT_MS);
};

// Only the queue calls are stubbed: `lib/jobs/recurring-registrations` runs for real against these
// handles, so the env-derived timing it pairs with each job stays under test.
vi.mock("@formbricks/jobs", () => ({
  ONE_SHOT_JOB_NAMES: {
    attachmentExport: "attachment-export.process",
    responsePipeline: "response-pipeline.process",
    webhookDelivery: "webhook-delivery.process",
    workflowRun: "workflow-run.process",
    workflowHttpRequestDelivery: "workflow-http-request.deliver",
    twoFactorSessionRevocation: "two-factor-session-revocation.process",
  },
  recurringJobs: {
    attachmentExportReconcile: {
      name: "attachment-export.reconcile",
      scheduleId: "attachment-export-reconcile",
      scope: "global",
      upsert: vi.fn(),
    },
    emailAuditMaintenance: {
      name: "email-audit.maintain",
      scheduleId: "email-audit-maintenance",
      scope: "global",
      upsert: mockUpsertEmailAuditMaintenance,
    },
    authzedProjectionDelivery: {
      name: "authzed-projection.deliver",
      scheduleId: "authzed-projection-delivery",
      scope: "global",
      upsert: mockUpsertAuthzedProjectionDelivery,
    },
    authzedReconciliationAudit: {
      name: "authzed-reconciliation.audit",
      scheduleId: "authzed-reconciliation-audit",
      scope: "global",
      upsert: mockUpsertAuthzedReconciliationAudit,
    },
    authzedSurveyAudit: {
      name: "authzed-survey.audit",
      scheduleId: "daily-authzed-survey-audit",
      scope: "global",
      upsert: vi.fn(),
    },
    creativeStatsFlush: {
      name: "creative-stats.flush",
      scheduleId: "creative-stats-flush",
      scope: "global",
      upsert: mockUpsertCreativeStatsFlush,
    },
    dataRetentionSweep: {
      name: "data-retention.sweep",
      scheduleId: "daily-data-retention-sweep",
      scope: "global",
      upsert: mockUpsertDataRetentionSweep,
    },
    deletionCleanupDrain: {
      name: "deletion-cleanup.drain",
      scheduleId: "deletion-cleanup-drain",
      scope: "global",
      upsert: mockUpsertDeletionCleanupDrain,
    },
    oauthClientCleanup: {
      name: "oauth-client.cleanup",
      scheduleId: "oauth-client-cleanup",
      scope: "global",
      upsert: vi.fn(),
    },
    surveyArchivePurge: {
      name: "survey-archive-purge.process",
      remove: mockRemoveSurveyArchivePurge,
      scheduleId: "daily-survey-archive-purge",
      scope: "global",
      upsert: mockUpsertSurveyArchivePurge,
    },
    surveyScheduling: {
      name: "survey-scheduling.reconcile",
      remove: mockRemoveSurveyScheduling,
      scheduleId: "daily-survey-scheduling",
      scope: "global",
      upsert: mockUpsertSurveyScheduling,
    },
    usageTelemetry: {
      name: "usage-telemetry.process",
      remove: mockRemoveUsageTelemetry,
      scheduleId: "daily-usage-telemetry",
      scope: "global",
      upsert: mockUpsertUsageTelemetry,
    },
    workflowRunReconcile: {
      name: "workflow-run.reconcile",
      remove: mockRemoveWorkflowRunReconcile,
      scheduleId: "workflow-run-reconcile",
      scope: "global",
      upsert: mockUpsertWorkflowRunReconcile,
    },
    workflowRunRetention: {
      name: "workflow-run.retention",
      scheduleId: "workflow-run-retention",
      scope: "global",
      upsert: mockUpsertWorkflowRunRetention,
    },
    workflowScheduleTick: {
      name: "workflow-schedule.tick",
      scheduleId: "workflow-schedule-tick",
      scope: "global",
      upsert: mockUpsertWorkflowScheduleTick,
    },
    workflowsUsageSnapshot: {
      name: "workflows-usage.snapshot",
      remove: mockRemoveWorkflowsUsageSnapshot,
      scheduleId: "daily-workflows-usage-snapshot",
      scope: "global",
      upsert: mockUpsertWorkflowsUsageSnapshot,
    },
  },
  startJobsRuntime: mockStartJobsRuntime,
}));

vi.mock("@/lib/jobs/config", () => ({
  getJobsQueueingConfig: mockGetJobsQueueingConfig,
  getJobsWorkerBootstrapConfig: mockGetJobsWorkerBootstrapConfig,
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    debug: mockDebug,
    error: mockError,
    info: vi.fn(),
    warn: mockWarn,
  },
}));

vi.mock("@/modules/storage/attachment-export/process-attachment-export-job", () => ({
  processAttachmentExportJob: vi.fn(),
}));
vi.mock("@/modules/storage/attachment-export/process-attachment-export-reconcile-job", () => ({
  processAttachmentExportReconcileJob: vi.fn(),
}));
vi.mock("@/modules/response-pipeline/lib/process-response-pipeline-job", () => ({
  processResponsePipelineJob: mockProcessResponsePipelineJob,
}));

vi.mock("@/modules/survey/scheduling/lib/process-survey-scheduling-job", () => ({
  processSurveySchedulingJob: mockProcessSurveySchedulingJob,
}));

vi.mock("@/modules/survey/archive/lib/process-survey-archive-purge-job", () => ({
  processSurveyArchivePurgeJob: mockProcessSurveyArchivePurgeJob,
}));

vi.mock("@/lib/telemetry/process-usage-telemetry-job", () => ({
  processUsageTelemetryJob: mockProcessUsageTelemetryJob,
}));

vi.mock("@/modules/ee/workflows/lib/runner/process-workflow-run-job", () => ({
  processWorkflowRunJob: mockProcessWorkflowRunJob,
}));

vi.mock("@/modules/ee/workflows/lib/runner/process-workflow-run-reconcile-job", () => ({
  processWorkflowRunReconcileJob: mockProcessWorkflowRunReconcileJob,
}));

vi.mock("@/modules/ee/workflows/lib/retention/process-workflow-run-retention-job", () => ({
  processWorkflowRunRetentionJob: mockProcessWorkflowRunRetentionJob,
}));

vi.mock("@/modules/ee/workflows/lib/schedule/process-workflow-schedule-tick-job", () => ({
  processWorkflowScheduleTickJob: mockProcessWorkflowScheduleTickJob,
}));

vi.mock("@/modules/ee/workflows/lib/analytics/process-workflows-usage-snapshot-job", () => ({
  processWorkflowsUsageSnapshotJob: mockProcessWorkflowsUsageSnapshotJob,
}));

vi.mock("@/modules/ee/data-retention/sweep/process-data-retention-sweep-job", () => ({
  processDataRetentionSweepJob: mockProcessDataRetentionSweepJob,
}));

vi.mock("@/modules/ee/creatives/lib/process-creative-stats-flush-job", () => ({
  CREATIVE_STATS_FLUSH_INTERVAL_MS: 60_000,
  processCreativeStatsFlushJob: mockProcessCreativeStatsFlushJob,
}));

vi.mock("@/modules/deletion-cleanup/lib/process-deletion-cleanup-drain-job", () => ({
  processDeletionCleanupDrainJob: mockProcessDeletionCleanupDrainJob,
}));

vi.mock("@/modules/auth/lib/oauth-client-cleanup", () => ({
  OAUTH_CLIENT_CLEANUP_INTERVAL_MS: 24 * 60 * 60 * 1000,
  processOauthClientCleanupJob: vi.fn(),
}));
vi.mock("@/modules/email/lib/email-audit-maintenance", () => ({
  processEmailAuditMaintenanceJob: mockProcessEmailAuditMaintenanceJob,
}));
vi.mock("@/modules/auth/lib/two-factor-session-revocation-job", () => ({
  processTwoFactorSessionRevocationJob: mockProcessTwoFactorSessionRevocationJob,
}));

vi.mock("@/lib/authzed/outbox-processor", () => ({
  observeAuthzedOutboxHealth: mockObserveAuthzedOutboxHealth,
  processAuthzedProjectionDeliveryJob: mockProcessAuthzedProjectionDeliveryJob,
}));

vi.mock("@/lib/authzed/outbox-safety-net", () => ({
  startAuthzedOutboxSafetyNet: mockStartAuthzedOutboxSafetyNet,
  stopAuthzedOutboxSafetyNet: mockStopAuthzedOutboxSafetyNet,
}));

vi.mock("@/lib/authzed/scheduled-reconciliation", () => ({
  processAuthzedScheduledReconciliationJob: mockProcessAuthzedScheduledReconciliationJob,
  processAuthzedSurveyAuditJob: vi.fn(),
}));

describe("instrumentation-jobs", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    online.enabled = true;
    vi.useFakeTimers();
    mockRemoveSurveyScheduling.mockResolvedValue(true);
    mockRemoveSurveyArchivePurge.mockResolvedValue(true);
    mockUpsertSurveyArchivePurge.mockResolvedValue({
      id: "archive-purge-schedule-1",
      name: "survey-archive-purge.process",
      queueName: "background-jobs",
    });
    mockRemoveUsageTelemetry.mockResolvedValue(true);
    mockUpsertUsageTelemetry.mockResolvedValue({
      id: "usage-telemetry-schedule-1",
      name: "usage-telemetry.process",
      queueName: "background-jobs",
    });
    mockRemoveWorkflowRunReconcile.mockResolvedValue(true);
    mockRemoveWorkflowsUsageSnapshot.mockResolvedValue(true);
    mockUpsertWorkflowsUsageSnapshot.mockResolvedValue({
      id: "workflows-usage-snapshot-schedule-1",
      name: "workflows-usage.snapshot",
      queueName: "background-jobs",
    });
    mockGetJobsQueueingConfig.mockReturnValue({
      enabled: false,
      redisUrl: null,
    });
  });

  afterEach(async () => {
    const { resetJobsWorkerRegistrationForTests } = await import("./instrumentation-jobs");
    await resetJobsWorkerRegistrationForTests();
    vi.useRealTimers();
  });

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

  slowTest("skips worker startup when disabled", async () => {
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
    expect(mockStartAuthzedOutboxSafetyNet).not.toHaveBeenCalled();
    expect(mockDebug).toHaveBeenCalledWith("BullMQ worker startup skipped");
  });

  slowTest("starts the worker once and registers handlers", async () => {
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
        "authzed-reconciliation.audit": expect.any(Function),
        "authzed-survey.audit": expect.any(Function),
        "creative-stats.flush": expect.any(Function),
        "data-retention.sweep": expect.any(Function),
        "deletion-cleanup.drain": expect.any(Function),
        "email-audit.maintain": expect.any(Function),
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
  });

  slowTest("reuses the in-flight startup promise", async () => {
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

  slowTest("logs and rethrows startup failures", async () => {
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
    expect(mockError).toHaveBeenCalledWith({ err: startupError }, "BullMQ worker registration failed");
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

  slowTest("retries worker startup after a transient failure", async () => {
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

  test("keeps the survey audit scheduler inactive until durable activation is observed", async () => {
    online.enabled = false;
    mockGetJobsQueueingConfig.mockReturnValue({ enabled: true, redisUrl: "redis://localhost:6379" });
    const { registerRecurringJobs } = await import("./instrumentation-jobs");
    const { RECURRING_JOB_REGISTRATIONS_BY_KEY } = await import("@/lib/jobs/recurring-registrations");
    const audit = RECURRING_JOB_REGISTRATIONS_BY_KEY.authzedSurveyAudit.job.upsert;
    await registerRecurringJobs();
    expect(audit).not.toHaveBeenCalled();
    online.enabled = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(audit).toHaveBeenCalledOnce();
    await registerRecurringJobs();
    expect(audit).toHaveBeenCalledOnce();
  });

  test("schedules the data retention sweep and cleanup drain only once the release is activated, but AuthZed delivery at once", async () => {
    online.enabled = false;
    mockGetJobsQueueingConfig.mockReturnValue({ enabled: true, redisUrl: "redis://localhost:6379" });
    const { registerRecurringJobs } = await import("./instrumentation-jobs");
    const { RECURRING_JOB_REGISTRATIONS_BY_KEY } = await import("@/lib/jobs/recurring-registrations");
    const sweep = RECURRING_JOB_REGISTRATIONS_BY_KEY.dataRetentionSweep.job.upsert;
    const drain = RECURRING_JOB_REGISTRATIONS_BY_KEY.deletionCleanupDrain.job.upsert;
    const emailAudit = RECURRING_JOB_REGISTRATIONS_BY_KEY.emailAuditMaintenance.job.upsert;
    const creativeStats = RECURRING_JOB_REGISTRATIONS_BY_KEY.creativeStatsFlush.job.upsert;
    const runRetention = RECURRING_JOB_REGISTRATIONS_BY_KEY.workflowRunRetention.job.upsert;
    const scheduleTick = RECURRING_JOB_REGISTRATIONS_BY_KEY.workflowScheduleTick.job.upsert;
    const delivery = RECURRING_JOB_REGISTRATIONS_BY_KEY.authzedProjectionDelivery.job.upsert;

    await registerRecurringJobs();
    expect(sweep).not.toHaveBeenCalled();
    expect(drain).not.toHaveBeenCalled();
    expect(emailAudit).not.toHaveBeenCalled();
    // Replicas of the previous release have no handler for the creative counter flush.
    expect(creativeStats).not.toHaveBeenCalled();
    // It deletes data, and replicas of the previous release have no handler for it.
    expect(runRetention).not.toHaveBeenCalled();
    // A server of the previous release never receives a Schedule tick (spec 5.4, "Rolling upgrade").
    expect(scheduleTick).not.toHaveBeenCalled();
    // Revocations must keep reaching SpiceDB throughout the upgrade, or every check fails closed.
    expect(delivery).toHaveBeenCalled();

    online.enabled = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sweep).toHaveBeenCalledOnce();
    expect(drain).toHaveBeenCalledOnce();
    expect(emailAudit).toHaveBeenCalledOnce();
    expect(creativeStats).toHaveBeenCalledOnce();
    expect(runRetention).toHaveBeenCalledOnce();
    expect(scheduleTick).toHaveBeenCalledOnce();
  });

  slowTest(
    "registers recurring schedules once when queueing is enabled without an in-process worker",
    async () => {
      mockGetJobsQueueingConfig.mockReturnValue({
        enabled: true,
        redisUrl: "redis://localhost:6379",
      });
      mockGetJobsWorkerBootstrapConfig.mockReturnValue({
        enabled: false,
        runtimeOptions: null,
      });
      mockUpsertSurveyScheduling.mockResolvedValue({
        id: "schedule-job-1",
        name: "survey-scheduling.reconcile",
        queueName: "background-jobs",
      });
      mockUpsertWorkflowRunReconcile.mockResolvedValue({
        id: "schedule-job-2",
        name: "workflow-run.reconcile",
        queueName: "background-jobs",
      });

      const { registerRecurringJobs } = await import("./instrumentation-jobs");
      const { SURVEY_SCHEDULING_DAILY_CRON_PATTERN, SURVEY_SCHEDULING_TIME_ZONE } =
        await import("@/modules/survey/scheduling/lib/constants");
      const { SURVEY_ARCHIVE_PURGE_DAILY_CRON_PATTERN, SURVEY_ARCHIVE_PURGE_TIME_ZONE } =
        await import("@/modules/survey/archive/lib/constants");
      const { USAGE_TELEMETRY_DAILY_CRON_PATTERN, USAGE_TELEMETRY_TIME_ZONE } =
        await import("@/lib/telemetry/constants");
      const { WORKFLOW_RUN_RECONCILE_INTERVAL_MS } =
        await import("@/modules/ee/workflows/lib/runner/reconcile-constants");
      const { WORKFLOWS_USAGE_SNAPSHOT_DAILY_CRON_PATTERN, WORKFLOWS_USAGE_SNAPSHOT_TIME_ZONE } =
        await import("@/modules/ee/workflows/lib/analytics/constants");
      const { DELETION_CLEANUP_DRAIN_INTERVAL_MS } = await import("@/modules/deletion-cleanup/lib/constants");
      const { WORKFLOW_RUN_RETENTION_INTERVAL_MS } =
        await import("@/modules/ee/workflows/lib/retention/constants");
      const { DATA_RETENTION_SWEEP_DAILY_CRON_PATTERN, DATA_RETENTION_SWEEP_TIME_ZONE } =
        await import("@/modules/ee/data-retention/sweep/constants");

      await registerRecurringJobs();
      await registerRecurringJobs();

      // The schedule identity and payload now belong to the job declaration in @formbricks/jobs (and are
      // asserted there); what this app owns, and what is asserted here, is the timing per job.
      expect(mockStartJobsRuntime).not.toHaveBeenCalled();
      expect(mockUpsertAuthzedProjectionDelivery).toHaveBeenCalledOnce();
      expect(mockUpsertAuthzedProjectionDelivery).toHaveBeenCalledWith({
        everyMs: 5_000,
        kind: "every",
      });
      expect(mockUpsertAuthzedReconciliationAudit).toHaveBeenCalledOnce();
      expect(mockUpsertAuthzedReconciliationAudit).toHaveBeenCalledWith({
        everyMs: 6 * 60 * 60 * 1_000,
        kind: "every",
      });
      expect(mockUpsertDataRetentionSweep).toHaveBeenCalledOnce();
      expect(mockUpsertDataRetentionSweep).toHaveBeenCalledWith({
        cronPattern: DATA_RETENTION_SWEEP_DAILY_CRON_PATTERN,
        kind: "cron",
        timeZone: DATA_RETENTION_SWEEP_TIME_ZONE,
      });
      // After the night's scheduling, before the archive purge at 01:30, in the same zone.
      expect(DATA_RETENTION_SWEEP_TIME_ZONE).toBe(SURVEY_SCHEDULING_TIME_ZONE);
      expect(mockUpsertDeletionCleanupDrain).toHaveBeenCalledOnce();
      expect(mockUpsertDeletionCleanupDrain).toHaveBeenCalledWith({
        everyMs: DELETION_CLEANUP_DRAIN_INTERVAL_MS,
        kind: "every",
      });
      expect(mockUpsertEmailAuditMaintenance).toHaveBeenCalledOnce();
      expect(mockUpsertEmailAuditMaintenance).toHaveBeenCalledWith({
        everyMs: 5 * 60_000,
        kind: "every",
      });
      // Creative counts reach the stats operation within about a minute (ENG-4000).
      expect(mockUpsertCreativeStatsFlush).toHaveBeenCalledOnce();
      expect(mockUpsertCreativeStatsFlush).toHaveBeenCalledWith({ everyMs: 60_000, kind: "every" });
      expect(mockUpsertSurveyScheduling).toHaveBeenCalledTimes(1);
      expect(mockUpsertSurveyScheduling).toHaveBeenCalledWith({
        cronPattern: SURVEY_SCHEDULING_DAILY_CRON_PATTERN,
        kind: "cron",
        timeZone: SURVEY_SCHEDULING_TIME_ZONE,
      });
      expect(mockUpsertSurveyArchivePurge).toHaveBeenCalledTimes(1);
      expect(mockUpsertSurveyArchivePurge).toHaveBeenCalledWith({
        cronPattern: SURVEY_ARCHIVE_PURGE_DAILY_CRON_PATTERN,
        kind: "cron",
        timeZone: SURVEY_ARCHIVE_PURGE_TIME_ZONE,
      });
      // The purge is offset from scheduling but must run in the same zone. It used to read a
      // NEXT_PUBLIC_ var that ENG-1665 renamed away, pinning it to the Europe/Berlin fallback
      // regardless of configuration (ENG-2244).
      expect(SURVEY_ARCHIVE_PURGE_TIME_ZONE).toBe(SURVEY_SCHEDULING_TIME_ZONE);
      expect(mockUpsertUsageTelemetry).toHaveBeenCalledTimes(1);
      // `immediately` is the point of this schedule, not an incidental option: without it an instance
      // that has just been identified sends no usage update until the next daily slot (ENG-2107).
      expect(mockUpsertUsageTelemetry).toHaveBeenCalledWith({
        cronPattern: USAGE_TELEMETRY_DAILY_CRON_PATTERN,
        immediately: true,
        kind: "cron",
        timeZone: USAGE_TELEMETRY_TIME_ZONE,
      });
      expect(mockUpsertWorkflowRunReconcile).toHaveBeenCalledTimes(1);
      expect(mockUpsertWorkflowRunReconcile).toHaveBeenCalledWith({
        everyMs: WORKFLOW_RUN_RECONCILE_INTERVAL_MS,
        kind: "every",
      });
      expect(mockUpsertWorkflowRunRetention).toHaveBeenCalledOnce();
      expect(mockUpsertWorkflowRunRetention).toHaveBeenCalledWith({
        everyMs: WORKFLOW_RUN_RETENTION_INTERVAL_MS,
        kind: "every",
      });
      expect(mockUpsertWorkflowScheduleTick).toHaveBeenCalledExactlyOnceWith({
        everyMs: 60_000,
        kind: "every",
      });
      expect(mockUpsertWorkflowsUsageSnapshot).toHaveBeenCalledTimes(1);
      expect(mockUpsertWorkflowsUsageSnapshot).toHaveBeenCalledWith({
        cronPattern: WORKFLOWS_USAGE_SNAPSHOT_DAILY_CRON_PATTERN,
        kind: "cron",
        timeZone: WORKFLOWS_USAGE_SNAPSHOT_TIME_ZONE,
      });
      // Upsert is idempotent and updates repeat options in place; removing first risks leaving the
      // scheduler with no delayed job (bullmq#3063).
      expect(mockRemoveSurveyScheduling).not.toHaveBeenCalled();
      expect(mockRemoveSurveyArchivePurge).not.toHaveBeenCalled();
      expect(mockRemoveUsageTelemetry).not.toHaveBeenCalled();
      expect(mockRemoveWorkflowRunReconcile).not.toHaveBeenCalled();
      expect(mockRemoveWorkflowsUsageSnapshot).not.toHaveBeenCalled();
    }
  );

  slowTest("retries recurring schedule registration after a transient failure", async () => {
    const scheduleError = new Error("schedule failed");

    mockGetJobsQueueingConfig.mockReturnValue({
      enabled: true,
      redisUrl: "redis://localhost:6379",
    });
    mockUpsertSurveyScheduling.mockRejectedValueOnce(scheduleError).mockResolvedValueOnce({
      id: "schedule-job-1",
      name: "survey-scheduling.reconcile",
      queueName: "background-jobs",
    });

    const { registerRecurringJobs } = await import("./instrumentation-jobs");

    await expect(registerRecurringJobs()).rejects.toThrow("schedule failed");
    expect(mockError).toHaveBeenCalledWith(
      { err: scheduleError },
      "BullMQ recurring job registration failed"
    );
    expect(mockWarn).toHaveBeenCalledWith(
      { retryDelayMs: 30_000 },
      "BullMQ recurring job registration retry scheduled"
    );

    await vi.advanceTimersByTimeAsync(30_000);

    expect(mockUpsertSurveyScheduling).toHaveBeenCalledTimes(2);
  });

  slowTest("clears registration state even when reset close fails", async () => {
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
      { err: expect.any(Error) },
      "BullMQ worker test reset close failed"
    );
  });
});
