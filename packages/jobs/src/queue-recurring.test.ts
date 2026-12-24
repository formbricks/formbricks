import { describe, expect, test, vi } from "vitest";
import {
  AUTHZED_PROJECTION_QUEUE_NAME,
  AUTHZED_RECONCILIATION_QUEUE_NAME,
  DATA_RETENTION_QUEUE_NAME,
  JOBS_DEFAULT_JOB_SCHEDULER_TEMPLATE_OPTIONS,
  JOBS_QUEUE_NAME,
  JOB_NAMES,
} from "./constants";
import { recurringJobs, upsertRecurringTestLogJobSchedule } from "./queue";
import {
  mockLoggerError,
  mockLoggerInfo,
  mockQueueRemoveJobScheduler,
  mockQueueUpsertJobScheduler,
  queueNamesOf,
  registerJobTestHooks,
  surveySchedulingJobData,
} from "./queue.test-fixture";
import { getRecurringJobSchedulerId } from "./schedules";

describe("@formbricks/jobs queue helpers", () => {
  registerJobTestHooks();

  test("upserts the data retention sweep schedule on its own queue, then retires the legacy one", async () => {
    mockQueueUpsertJobScheduler.mockResolvedValue({ id: "sweep-1" });
    mockQueueRemoveJobScheduler.mockResolvedValue(false);

    await recurringJobs.dataRetentionSweep.upsert({ cronPattern: "0 1 * * *", kind: "cron" });

    expect(queueNamesOf(mockQueueUpsertJobScheduler)).toEqual([DATA_RETENTION_QUEUE_NAME]);
    expect(queueNamesOf(mockQueueRemoveJobScheduler)).toEqual([JOBS_QUEUE_NAME]);
  });

  test.each([
    ["authzedReconciliationAudit", 6 * 60 * 60 * 1_000],
    ["authzedSurveyAudit", 24 * 60 * 60 * 1_000],
  ] as const)(
    "upserts the %s schedule on the AuthZed reconciliation queue, then retires the legacy one",
    async (key, everyMs) => {
      mockQueueUpsertJobScheduler.mockResolvedValue({ id: `${key}-1` });
      mockQueueRemoveJobScheduler.mockResolvedValue(true);

      await recurringJobs[key].upsert({ everyMs, kind: "every" });

      expect(queueNamesOf(mockQueueUpsertJobScheduler)).toEqual([AUTHZED_RECONCILIATION_QUEUE_NAME]);
      expect(queueNamesOf(mockQueueRemoveJobScheduler)).toEqual([JOBS_QUEUE_NAME]);
      expect(mockQueueUpsertJobScheduler.mock.invocationCallOrder[0]).toBeLessThan(
        mockQueueRemoveJobScheduler.mock.invocationCallOrder[0]
      );
    }
  );

  test("upserts the AuthZed delivery schedule on its own queue, then retires the legacy one", async () => {
    mockQueueUpsertJobScheduler.mockResolvedValue({ id: "delivery-1" });
    mockQueueRemoveJobScheduler.mockResolvedValue(true);

    await recurringJobs.authzedProjectionDelivery.upsert({ everyMs: 5_000, kind: "every" });

    const schedulerId = "authzed-projection.deliver:global:authzed-projection-delivery";
    expect(mockQueueUpsertJobScheduler).toHaveBeenCalledOnce();
    expect(mockQueueUpsertJobScheduler).toHaveBeenCalledWith(
      schedulerId,
      { endDate: undefined, every: 5_000, limit: undefined, startDate: undefined },
      expect.objectContaining({ name: JOB_NAMES.authzedProjectionDelivery })
    );
    expect(queueNamesOf(mockQueueUpsertJobScheduler)).toEqual([AUTHZED_PROJECTION_QUEUE_NAME]);
    // The scheduler a previous build left on the default queue is removed by the same id…
    expect(mockQueueRemoveJobScheduler).toHaveBeenCalledExactlyOnceWith(schedulerId);
    expect(queueNamesOf(mockQueueRemoveJobScheduler)).toEqual([JOBS_QUEUE_NAME]);
    // …and only after the new one exists, so the job is never left without a schedule.
    expect(mockQueueUpsertJobScheduler.mock.invocationCallOrder[0]).toBeLessThan(
      mockQueueRemoveJobScheduler.mock.invocationCallOrder[0]
    );
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      {
        jobName: JOB_NAMES.authzedProjectionDelivery,
        legacyQueueName: JOBS_QUEUE_NAME,
        queueName: AUTHZED_PROJECTION_QUEUE_NAME,
        schedulerId,
      },
      "Removed legacy BullMQ schedule from the default queue"
    );
  });

  test("treats an absent legacy schedule as already retired", async () => {
    mockQueueUpsertJobScheduler.mockResolvedValue({ id: "delivery-1" });
    mockQueueRemoveJobScheduler.mockResolvedValue(false);

    await expect(
      recurringJobs.authzedProjectionDelivery.upsert({ everyMs: 5_000, kind: "every" })
    ).resolves.toEqual({ id: "delivery-1" });

    expect(mockQueueRemoveJobScheduler).toHaveBeenCalledOnce();
    expect(mockLoggerInfo).not.toHaveBeenCalled();
  });

  test("fails the upsert when the legacy schedule cannot be retired, so registration retries it", async () => {
    const redisError = new Error("redis down");
    mockQueueUpsertJobScheduler.mockResolvedValue({ id: "delivery-1" });
    mockQueueRemoveJobScheduler.mockRejectedValueOnce(redisError);

    await expect(
      recurringJobs.authzedProjectionDelivery.upsert({ everyMs: 5_000, kind: "every" })
    ).rejects.toThrow("redis down");

    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        errName: "Error",
        errStack: expect.any(String) as string,
        jobName: JOB_NAMES.authzedProjectionDelivery,
      }),
      "Failed to upsert BullMQ AuthZed projection delivery schedule"
    );
  });

  test("leaves the default queue alone for jobs that never moved", async () => {
    mockQueueUpsertJobScheduler.mockResolvedValue({ id: "drain-1" });

    await recurringJobs.deletionCleanupDrain.upsert({ everyMs: 300_000, kind: "every" });

    expect(queueNamesOf(mockQueueUpsertJobScheduler)).toEqual([JOBS_QUEUE_NAME]);
    expect(mockQueueRemoveJobScheduler).not.toHaveBeenCalled();
  });

  test("identifies the schedule on removal failure without logging the rejected value", async () => {
    const failure = { message: "private scheduler data" };
    mockQueueRemoveJobScheduler.mockRejectedValueOnce(failure);

    await expect(recurringJobs.authzedProjectionDelivery.remove()).rejects.toBe(failure);

    expect(mockLoggerError).toHaveBeenCalledWith(
      {
        jobName: JOB_NAMES.authzedProjectionDelivery,
        scheduleId: "authzed-projection-delivery",
        scope: "global",
        errType: "object",
      },
      "Failed to remove BullMQ AuthZed projection delivery schedule"
    );
  });

  test("removes the AuthZed delivery schedule from its own queue and the legacy one", async () => {
    // Only the legacy queue still holds the scheduler. Keyed on the queue rather than call order, so a
    // routing regression fails this test instead of leaking queued return values into the next one.
    mockQueueRemoveJobScheduler.mockImplementation(function (this: { name: string }) {
      return Promise.resolve(this.name === JOBS_QUEUE_NAME);
    });

    await expect(recurringJobs.authzedProjectionDelivery.remove()).resolves.toBe(true);

    expect(queueNamesOf(mockQueueRemoveJobScheduler)).toEqual([
      AUTHZED_PROJECTION_QUEUE_NAME,
      JOBS_QUEUE_NAME,
    ]);
  });

  test("upserts a recurring scheduler using engine-neutral schedule types", async () => {
    mockQueueUpsertJobScheduler.mockResolvedValue({
      id: "job-4",
      name: JOB_NAMES.testLog,
      queueName: JOBS_QUEUE_NAME,
    });

    await upsertRecurringTestLogJobSchedule(
      {
        scheduleId: "nightly-test-log",
        scope: "environment_123",
      },
      {
        cronPattern: "0 2 * * *",
        kind: "cron",
        timeZone: "UTC",
      },
      { message: "hello recurring world" }
    );

    expect(mockQueueUpsertJobScheduler).toHaveBeenCalledWith(
      getRecurringJobSchedulerId(JOB_NAMES.testLog, {
        scheduleId: "nightly-test-log",
        scope: "environment_123",
      }),
      {
        endDate: undefined,
        immediately: undefined,
        limit: undefined,
        pattern: "0 2 * * *",
        startDate: undefined,
        tz: "UTC",
      },
      {
        data: { message: "hello recurring world" },
        name: JOB_NAMES.testLog,
        opts: JOBS_DEFAULT_JOB_SCHEDULER_TEMPLATE_OPTIONS,
      }
    );
  });

  test("upserts a recurring schedule through its handle using an every schedule", async () => {
    mockQueueUpsertJobScheduler.mockResolvedValue({
      id: "job-reconcile-1",
      name: JOB_NAMES.workflowRunReconcile,
      queueName: JOBS_QUEUE_NAME,
    });

    await recurringJobs.workflowRunReconcile.upsert({ everyMs: 180_000, kind: "every" });

    expect(mockQueueUpsertJobScheduler).toHaveBeenCalledWith(
      "workflow-run.reconcile:global:workflow-run-reconcile",
      { endDate: undefined, every: 180_000, limit: undefined, startDate: undefined },
      {
        data: { scope: "global" },
        name: JOB_NAMES.workflowRunReconcile,
        opts: JOBS_DEFAULT_JOB_SCHEDULER_TEMPLATE_OPTIONS,
      }
    );
  });

  test("upserts a recurring schedule through its handle using a cron schedule", async () => {
    mockQueueUpsertJobScheduler.mockResolvedValue({
      id: "job-scheduling-1",
      name: JOB_NAMES.surveyScheduling,
      queueName: JOBS_QUEUE_NAME,
    });

    const scheduledJob = await recurringJobs.surveyScheduling.upsert({
      cronPattern: "0 0 * * *",
      kind: "cron",
      timeZone: "Etc/GMT-1",
    });

    expect(mockQueueUpsertJobScheduler).toHaveBeenCalledWith(
      "survey-scheduling.reconcile:global:daily-survey-scheduling",
      {
        endDate: undefined,
        immediately: undefined,
        limit: undefined,
        pattern: "0 0 * * *",
        startDate: undefined,
        tz: "Etc/GMT-1",
      },
      {
        data: surveySchedulingJobData,
        name: JOB_NAMES.surveyScheduling,
        opts: JOBS_DEFAULT_JOB_SCHEDULER_TEMPLATE_OPTIONS,
      }
    );
    expect(scheduledJob.id).toBe("job-scheduling-1");
  });

  test("removes a recurring schedule using the identity it owns", async () => {
    mockQueueRemoveJobScheduler.mockResolvedValue(true);

    const removed = await recurringJobs.surveyScheduling.remove();

    expect(removed).toBe(true);
    expect(mockQueueRemoveJobScheduler).toHaveBeenCalledWith(
      "survey-scheduling.reconcile:global:daily-survey-scheduling"
    );
  });

  // These ids address schedules that already exist in production Redis. Changing one orphans the live
  // schedule instead of updating it, so they are pinned as literals here rather than derived.
  test.each([
    ["authzedProjectionDelivery", "authzed-projection.deliver:global:authzed-projection-delivery"],
    ["authzedReconciliationAudit", "authzed-reconciliation.audit:global:authzed-reconciliation-audit"],
    ["authzedSurveyAudit", "authzed-survey.audit:global:daily-authzed-survey-audit"],
    ["creativeStatsFlush", "creative-stats.flush:global:creative-stats-flush"],
    ["dataRetentionSweep", "data-retention.sweep:global:daily-data-retention-sweep"],
    ["deletionCleanupDrain", "deletion-cleanup.drain:global:deletion-cleanup-drain"],
    ["oauthClientCleanup", "oauth-client.cleanup:global:oauth-client-cleanup"],
    ["surveyArchivePurge", "survey-archive-purge.process:global:daily-survey-archive-purge"],
    ["surveyScheduling", "survey-scheduling.reconcile:global:daily-survey-scheduling"],
    ["usageTelemetry", "usage-telemetry.process:global:daily-usage-telemetry"],
    ["workflowRunReconcile", "workflow-run.reconcile:global:workflow-run-reconcile"],
    ["workflowRunRetention", "workflow-run.retention:global:workflow-run-retention"],
    ["workflowScheduleTick", "workflow-schedule.tick:global:workflow-schedule-tick"],
    ["workflowsUsageSnapshot", "workflows-usage.snapshot:global:daily-workflows-usage-snapshot"],
  ] as const)("keeps the %s scheduler id stable", async (key, expectedSchedulerId) => {
    mockQueueUpsertJobScheduler.mockResolvedValue({
      id: "job-id-parity",
      name: recurringJobs[key].name,
      queueName: JOBS_QUEUE_NAME,
    });

    await recurringJobs[key].upsert({ everyMs: 60_000, kind: "every" });

    expect(mockQueueUpsertJobScheduler).toHaveBeenCalledWith(
      expectedSchedulerId,
      expect.anything(),
      expect.objectContaining({ name: recurringJobs[key].name })
    );
    expect(getRecurringJobSchedulerId(recurringJobs[key].name, recurringJobs[key])).toBe(expectedSchedulerId);
  });
});

vi.mock("./connection", async () => (await import("./queue.test-fixture")).connectionBoundaryMock);
vi.mock("@formbricks/logger", async () => (await import("./queue.test-fixture")).loggerBoundaryMock);
vi.mock("bullmq", async () => (await import("./queue.test-fixture")).bullmqBoundaryMock);
