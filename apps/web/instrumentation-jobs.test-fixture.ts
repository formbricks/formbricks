import { afterEach, beforeEach, vi } from "vitest";

const online = vi.hoisted(() => ({ enabled: true }));

vi.mock("@/lib/upgrade/compatibility", () => ({
  isNewReleaseWorkEnabled: () => Promise.resolve(online.enabled),
}));

export const mockStartJobsRuntime = vi.fn();

export const mockRemoveSurveyScheduling = vi.fn();

export const mockUpsertSurveyScheduling = vi.fn();

export const mockRemoveSurveyArchivePurge = vi.fn();

export const mockUpsertSurveyArchivePurge = vi.fn();

export const mockRemoveUsageTelemetry = vi.fn();

export const mockUpsertUsageTelemetry = vi.fn();

export const mockRemoveWorkflowRunReconcile = vi.fn();

export const mockUpsertWorkflowRunReconcile = vi.fn();

export const mockUpsertWorkflowRunRetention = vi.fn();
export const mockUpsertWorkflowScheduleTick = vi.fn();

export const mockRemoveWorkflowsUsageSnapshot = vi.fn();

export const mockUpsertWorkflowsUsageSnapshot = vi.fn();

export const mockUpsertAuthzedProjectionDelivery = vi.fn();

export const mockUpsertAuthzedReconciliationAudit = vi.fn();

export const mockUpsertDeletionCleanupDrain = vi.fn();

export const mockUpsertDataRetentionSweep = vi.fn();

export const mockUpsertCreativeStatsFlush = vi.fn();

export const mockUpsertEmailAuditMaintenance = vi.fn();

export const mockDebug = vi.fn();

export const mockError = vi.fn();

export const mockWarn = vi.fn();

export const mockGetJobsQueueingConfig = vi.fn();

export const mockGetJobsWorkerBootstrapConfig = vi.fn();

export const mockProcessResponsePipelineJob = vi.fn();

export const mockProcessSurveySchedulingJob = vi.fn();

export const mockProcessSurveyArchivePurgeJob = vi.fn();

export const mockProcessUsageTelemetryJob = vi.fn();

export const mockProcessWorkflowRunJob = vi.fn();

export const mockProcessWorkflowRunReconcileJob = vi.fn();

export const mockProcessWorkflowRunRetentionJob = vi.fn();
export const mockProcessWorkflowScheduleTickJob = vi.fn();
export const mockProcessTwoFactorSessionRevocationJob = vi.fn();
export const mockProcessFeedbackSourceImportJob = vi.fn();

export const mockProcessWorkflowsUsageSnapshotJob = vi.fn();

export const mockProcessAuthzedProjectionDeliveryJob = vi.fn();

export const mockObserveAuthzedOutboxHealth = vi.fn();

export const mockStartAuthzedOutboxSafetyNet = vi.fn();

export const mockStopAuthzedOutboxSafetyNet = vi.fn();

export const mockProcessAuthzedScheduledReconciliationJob = vi.fn();

export const mockProcessDeletionCleanupDrainJob = vi.fn();

export const mockProcessDataRetentionSweepJob = vi.fn();

export const mockProcessCreativeStatsFlushJob = vi.fn();

export const mockProcessEmailAuditMaintenanceJob = vi.fn();

// Only the queue calls are stubbed: `lib/jobs/recurring-registrations` runs for real against these
// handles, so the env-derived timing it pairs with each job stays under test.
vi.mock("@formbricks/jobs", () => ({
  ONE_SHOT_JOB_NAMES: {
    attachmentExport: "attachment-export.process",
    feedbackSourceImport: "feedback-source-import.process",
    responsePipeline: "response-pipeline.process",
    webhookDelivery: "webhook-delivery.process",
    workflowRun: "workflow-run.process",
    twoFactorSessionRevocation: "two-factor-session-revocation.process",
    workflowHttpRequestDelivery: "workflow-http-request.deliver",
  },
  recurringJobs: {
    taxonomyContextDelivery: {
      name: "taxonomy-context.deliver",
      scheduleId: "taxonomy-context-delivery",
      scope: "global",
      upsert: vi.fn(),
    },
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

export const mockObserveJobsQueueStatus = vi.fn();

export const mockJobsWorkerMetricHooks = { onJobFinished: vi.fn(), onJobStalled: vi.fn() };

vi.mock("@/lib/jobs/metrics", () => ({
  jobsWorkerMetricHooks: mockJobsWorkerMetricHooks,
  observeJobsQueueStatus: mockObserveJobsQueueStatus,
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

// The real module pulls in the workflow runner's module graph, which dominated the cold first import of
// `lib/jobs/recurring-registrations` and timed out the first test on a loaded runner (ENG-7835).
vi.mock("@/modules/ee/workflows/lib/runner/deliver-http-request-job", () => ({
  processWorkflowHttpRequestDeliveryJob: vi.fn(),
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
// The real module pulls in the Hub client and the survey and response services.
vi.mock("@/lib/feedback-source/import-job", () => ({
  processFeedbackSourceImportJob: mockProcessFeedbackSourceImportJob,
}));

vi.mock("@/modules/auth/lib/two-factor-session-revocation-job", () => ({
  processTwoFactorSessionRevocationJob: mockProcessTwoFactorSessionRevocationJob,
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

vi.mock("@/lib/authzed/outbox-processor", () => ({
  observeAuthzedOutboxHealth: mockObserveAuthzedOutboxHealth,
  processAuthzedProjectionDeliveryJob: mockProcessAuthzedProjectionDeliveryJob,
}));

vi.mock("@/modules/ee/knowledge-graphs/lib/process-taxonomy-context-delivery-job", () => ({
  processTaxonomyContextDeliveryJob: vi.fn(),
}));

vi.mock("@/lib/authzed/outbox-safety-net", () => ({
  startAuthzedOutboxSafetyNet: mockStartAuthzedOutboxSafetyNet,
  stopAuthzedOutboxSafetyNet: mockStopAuthzedOutboxSafetyNet,
}));

vi.mock("@/lib/authzed/scheduled-reconciliation", () => ({
  processAuthzedScheduledReconciliationJob: mockProcessAuthzedScheduledReconciliationJob,
  processAuthzedSurveyAuditJob: vi.fn(),
}));
export const registerJobTestHooks = () => {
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
};

export { online };
