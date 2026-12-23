import { describe, expect, test, vi } from "vitest";
import {
  mockError,
  mockGetJobsQueueingConfig,
  mockGetJobsWorkerBootstrapConfig,
  mockRemoveSurveyArchivePurge,
  mockRemoveSurveyScheduling,
  mockRemoveUsageTelemetry,
  mockRemoveWorkflowRunReconcile,
  mockRemoveWorkflowsUsageSnapshot,
  mockStartJobsRuntime,
  mockUpsertAuthzedProjectionDelivery,
  mockUpsertAuthzedReconciliationAudit,
  mockUpsertCreativeStatsFlush,
  mockUpsertDataRetentionSweep,
  mockUpsertDeletionCleanupDrain,
  mockUpsertEmailAuditMaintenance,
  mockUpsertSurveyArchivePurge,
  mockUpsertSurveyScheduling,
  mockUpsertUsageTelemetry,
  mockUpsertWorkflowRunReconcile,
  mockUpsertWorkflowRunRetention,
  mockUpsertWorkflowScheduleTick,
  mockUpsertWorkflowsUsageSnapshot,
  mockWarn,
  online,
  registerJobTestHooks,
} from "./instrumentation-jobs.test-fixture";

describe("instrumentation-jobs", () => {
  registerJobTestHooks();

  const SLOW = { timeout: 15_000 };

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
    const contextDelivery = RECURRING_JOB_REGISTRATIONS_BY_KEY.taxonomyContextDelivery.job.upsert;

    await registerRecurringJobs();
    expect(sweep).not.toHaveBeenCalled();
    expect(drain).not.toHaveBeenCalled();
    expect(emailAudit).not.toHaveBeenCalled();
    // Replicas of the previous release have no handler for the creative counter flush.
    expect(creativeStats).not.toHaveBeenCalled();
    // It deletes data, and replicas of the previous release have no handler for it.
    expect(runRetention).not.toHaveBeenCalled();
    expect(scheduleTick).not.toHaveBeenCalled();
    // Revocations must keep reaching SpiceDB throughout the upgrade, or every check fails closed.
    expect(delivery).toHaveBeenCalled();
    expect(contextDelivery).not.toHaveBeenCalled();

    online.enabled = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sweep).toHaveBeenCalledOnce();
    expect(drain).toHaveBeenCalledOnce();
    expect(emailAudit).toHaveBeenCalledOnce();
    expect(creativeStats).toHaveBeenCalledOnce();
    expect(runRetention).toHaveBeenCalledOnce();
    expect(scheduleTick).toHaveBeenCalledOnce();
    expect(contextDelivery).toHaveBeenCalledOnce();
  });

  test(
    "registers recurring schedules once when queueing is enabled without an in-process worker",
    SLOW,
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

  test("retries recurring schedule registration after a transient failure", SLOW, async () => {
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
      { err: { errName: "Error", errStack: expect.any(String) } },
      "BullMQ recurring job registration failed"
    );
    expect(mockWarn).toHaveBeenCalledWith(
      { retryDelayMs: 30_000 },
      "BullMQ recurring job registration retry scheduled"
    );

    await vi.advanceTimersByTimeAsync(30_000);

    expect(mockUpsertSurveyScheduling).toHaveBeenCalledTimes(2);
  });
});
