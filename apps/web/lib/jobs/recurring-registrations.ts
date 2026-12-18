import {
  type JobHandler,
  type JobHandlerOverrides,
  ONE_SHOT_JOB_NAMES,
  type RecurringJobHandle,
  type TAttachmentExportJobData,
  type TFeedbackSourceImportJobData,
  type TGlobalScopeJobData,
  type TRecurringBackgroundJobSchedule,
  type TRecurringJobKey,
  type TResponsePipelineJobData,
  type TTwoFactorSessionRevocationJobData,
  type TWebhookDeliveryJobData,
  type TWorkflowHttpRequestDeliveryJobData,
  type TWorkflowRunJobData,
  recurringJobs,
} from "@formbricks/jobs";
import { processAuthzedProjectionDeliveryJob } from "@/lib/authzed/outbox-processor";
import {
  processAuthzedScheduledReconciliationJob,
  processAuthzedSurveyAuditJob,
} from "@/lib/authzed/scheduled-reconciliation";
import { processFeedbackSourceImportJob } from "@/lib/feedback-source/import-job";
import { toJobHandlerOverride } from "@/lib/jobs/handler-override";
import { USAGE_TELEMETRY_DAILY_CRON_PATTERN, USAGE_TELEMETRY_TIME_ZONE } from "@/lib/telemetry/constants";
import { processUsageTelemetryJob } from "@/lib/telemetry/process-usage-telemetry-job";
import {
  OAUTH_CLIENT_CLEANUP_INTERVAL_MS,
  processOauthClientCleanupJob,
} from "@/modules/auth/lib/oauth-client-cleanup";
import { processTwoFactorSessionRevocationJob } from "@/modules/auth/lib/two-factor-session-revocation-job";
import { DELETION_CLEANUP_DRAIN_INTERVAL_MS } from "@/modules/deletion-cleanup/lib/constants";
import { processDeletionCleanupDrainJob } from "@/modules/deletion-cleanup/lib/process-deletion-cleanup-drain-job";
import {
  CREATIVE_STATS_FLUSH_INTERVAL_MS,
  processCreativeStatsFlushJob,
} from "@/modules/ee/creatives/lib/process-creative-stats-flush-job";
import {
  DATA_RETENTION_SWEEP_DAILY_CRON_PATTERN,
  DATA_RETENTION_SWEEP_TIME_ZONE,
} from "@/modules/ee/data-retention/sweep/constants";
import { processDataRetentionSweepJob } from "@/modules/ee/data-retention/sweep/process-data-retention-sweep-job";
import { processTaxonomyContextDeliveryJob } from "@/modules/ee/knowledge-graphs/lib/process-taxonomy-context-delivery-job";
import {
  WORKFLOWS_USAGE_SNAPSHOT_DAILY_CRON_PATTERN,
  WORKFLOWS_USAGE_SNAPSHOT_TIME_ZONE,
} from "@/modules/ee/workflows/lib/analytics/constants";
import { processWorkflowsUsageSnapshotJob } from "@/modules/ee/workflows/lib/analytics/process-workflows-usage-snapshot-job";
import { WORKFLOW_RUN_RETENTION_INTERVAL_MS } from "@/modules/ee/workflows/lib/retention/constants";
import { processWorkflowRunRetentionJob } from "@/modules/ee/workflows/lib/retention/process-workflow-run-retention-job";
import { processWorkflowHttpRequestDeliveryJob } from "@/modules/ee/workflows/lib/runner/deliver-http-request-job";
import { processWorkflowRunJob } from "@/modules/ee/workflows/lib/runner/process-workflow-run-job";
import { processWorkflowRunReconcileJob } from "@/modules/ee/workflows/lib/runner/process-workflow-run-reconcile-job";
import { WORKFLOW_RUN_RECONCILE_INTERVAL_MS } from "@/modules/ee/workflows/lib/runner/reconcile-constants";
import { WORKFLOW_SCHEDULE_TICK_INTERVAL_MS } from "@/modules/ee/workflows/lib/schedule/constants";
import { processWorkflowScheduleTickJob } from "@/modules/ee/workflows/lib/schedule/process-workflow-schedule-tick-job";
import { processEmailAuditMaintenanceJob } from "@/modules/email/lib/email-audit-maintenance";
import { processResponsePipelineJob } from "@/modules/response-pipeline/lib/process-response-pipeline-job";
import { processWebhookDeliveryJob } from "@/modules/response-pipeline/lib/process-webhook-delivery-job";
import { processAttachmentExportJob } from "@/modules/storage/attachment-export/process-attachment-export-job";
import { processAttachmentExportReconcileJob } from "@/modules/storage/attachment-export/process-attachment-export-reconcile-job";
import {
  SURVEY_ARCHIVE_PURGE_DAILY_CRON_PATTERN,
  SURVEY_ARCHIVE_PURGE_TIME_ZONE,
} from "@/modules/survey/archive/lib/constants";
import { processSurveyArchivePurgeJob } from "@/modules/survey/archive/lib/process-survey-archive-purge-job";
import {
  SURVEY_SCHEDULING_DAILY_CRON_PATTERN,
  SURVEY_SCHEDULING_TIME_ZONE,
} from "@/modules/survey/scheduling/lib/constants";
import { processSurveySchedulingJob } from "@/modules/survey/scheduling/lib/process-survey-scheduling-job";

interface RecurringJobRegistration {
  handler: JobHandler<TGlobalScopeJobData>;
  job: RecurringJobHandle;
  schedule: TRecurringBackgroundJobSchedule;
  requiresReleaseActivation?: boolean;
}

/**
 * The app's half of each recurring job: when it runs (env-derived timing) and what runs. The job name,
 * schedule identity and payload live with the declaration in `@formbricks/jobs`, so neither the name nor
 * the identity is ever spelled out here — which is what keeps the schedule and its handler in step.
 *
 * Keyed by `TRecurringJobKey` deliberately: declaring a new job in `recurringJobDescriptors` without
 * adding it here is then a build error rather than a job that quietly never runs — its schedule would
 * never be upserted and its handler never registered.
 *
 * The key only forces an entry to *exist*; pairing a key with another job's handle still type-checks,
 * and would be worse than a swap (both entries upsert the same scheduler, so one job's schedule is never
 * registered at all). A test pins the pairing instead.
 */
export const RECURRING_JOB_REGISTRATIONS_BY_KEY: Record<TRecurringJobKey, RecurringJobRegistration> = {
  taxonomyContextDelivery: {
    requiresReleaseActivation: true,
    handler: processTaxonomyContextDeliveryJob,
    job: recurringJobs.taxonomyContextDelivery,
    schedule: { everyMs: 5_000, kind: "every" },
  },
  attachmentExportReconcile: {
    requiresReleaseActivation: true,
    handler: processAttachmentExportReconcileJob,
    job: recurringJobs.attachmentExportReconcile,
    schedule: { everyMs: 5 * 60_000, kind: "every" },
  },
  emailAuditMaintenance: {
    requiresReleaseActivation: true,
    handler: processEmailAuditMaintenanceJob,
    job: recurringJobs.emailAuditMaintenance,
    schedule: { everyMs: 5 * 60_000, kind: "every" },
  },
  authzedProjectionDelivery: {
    handler: processAuthzedProjectionDeliveryJob,
    job: recurringJobs.authzedProjectionDelivery,
    schedule: {
      everyMs: 5_000,
      kind: "every",
    },
  },
  authzedReconciliationAudit: {
    handler: processAuthzedScheduledReconciliationJob,
    job: recurringJobs.authzedReconciliationAudit,
    schedule: {
      everyMs: 6 * 60 * 60 * 1_000,
      kind: "every",
    },
  },
  // ENG-3282: daily rather than six-hourly — its cost grows with the number of surveys, not grants.
  authzedSurveyAudit: {
    requiresReleaseActivation: true,
    handler: processAuthzedSurveyAuditJob,
    job: recurringJobs.authzedSurveyAudit,
    schedule: {
      everyMs: 24 * 60 * 60 * 1_000,
      kind: "every",
    },
  },
  // ENG-4000: new in this release, so scheduled only once the release is activated (older replicas
  // have no handler). Idempotent, so an overlapping or retried run is harmless.
  creativeStatsFlush: {
    requiresReleaseActivation: true,
    handler: processCreativeStatsFlushJob,
    job: recurringJobs.creativeStatsFlush,
    schedule: {
      everyMs: CREATIVE_STATS_FLUSH_INTERVAL_MS,
      kind: "every",
    },
  },
  // New in this release, like the cleanup drain below: during an online upgrade, scheduled only once
  // the release is activated (older replicas have no handler for either, and the sweep acts on data).
  dataRetentionSweep: {
    requiresReleaseActivation: true,
    handler: processDataRetentionSweepJob,
    job: recurringJobs.dataRetentionSweep,
    schedule: {
      cronPattern: DATA_RETENTION_SWEEP_DAILY_CRON_PATTERN,
      kind: "cron",
      timeZone: DATA_RETENTION_SWEEP_TIME_ZONE,
    },
  },
  deletionCleanupDrain: {
    requiresReleaseActivation: true,
    handler: processDeletionCleanupDrainJob,
    job: recurringJobs.deletionCleanupDrain,
    schedule: {
      everyMs: DELETION_CLEANUP_DRAIN_INTERVAL_MS,
      kind: "every",
    },
  },
  // ENG-7314: new in this release, so scheduled only once the release is activated (older replicas have no
  // handler for it, and it deletes rows). Idempotent, so an overlapping or retried run is harmless.
  oauthClientCleanup: {
    requiresReleaseActivation: true,
    handler: processOauthClientCleanupJob,
    job: recurringJobs.oauthClientCleanup,
    schedule: {
      everyMs: OAUTH_CLIENT_CLEANUP_INTERVAL_MS,
      kind: "every",
    },
  },
  surveyArchivePurge: {
    handler: processSurveyArchivePurgeJob,
    job: recurringJobs.surveyArchivePurge,
    schedule: {
      cronPattern: SURVEY_ARCHIVE_PURGE_DAILY_CRON_PATTERN,
      kind: "cron",
      timeZone: SURVEY_ARCHIVE_PURGE_TIME_ZONE,
    },
  },
  surveyScheduling: {
    handler: processSurveySchedulingJob,
    job: recurringJobs.surveyScheduling,
    schedule: {
      cronPattern: SURVEY_SCHEDULING_DAILY_CRON_PATTERN,
      kind: "cron",
      timeZone: SURVEY_SCHEDULING_TIME_ZONE,
    },
  },
  usageTelemetry: {
    handler: processUsageTelemetryJob,
    job: recurringJobs.usageTelemetry,
    schedule: {
      cronPattern: USAGE_TELEMETRY_DAILY_CRON_PATTERN,
      // The daily pattern keeps a long-running instance reporting. What covers an instance that is
      // *not* up at 02:15 UTC — the case the GTM need calls out, an instance identified and then
      // barely run (ENG-2107) — is that a missed tick is not skipped: the upsert re-adds the overdue
      // iteration with its original timestamp, so the delay clamps to 0 and it runs at the next boot.
      //
      // `immediately` fires **once per scheduler**, not once per boot. BullMQ's repeat strategy does
      // return "now" when it is set, but `addJobScheduler-11.lua` discards that: when the upsert
      // removed a pending job for this scheduler it sets `nextMillis = prevMillis` ("the job has been
      // removed and we want to replace it, so lets use the same millis"), which is every boot after
      // the first. So its real effect is the first-ever registration — which is exactly where it is
      // wanted, since this scheduler is new: every instance upgrading past this change registers it
      // for the first time and reports on that boot rather than waiting for the first 02:15 slot.
      // It is also cheap: `sendTelemetryEvents` is gated on a shared 24h timestamp in Redis, so that
      // run is a single Redis read whenever an update already went out.
      immediately: true,
      kind: "cron",
      timeZone: USAGE_TELEMETRY_TIME_ZONE,
    },
  },
  workflowRunReconcile: {
    handler: processWorkflowRunReconcileJob,
    job: recurringJobs.workflowRunReconcile,
    schedule: {
      everyMs: WORKFLOW_RUN_RECONCILE_INTERVAL_MS,
      kind: "every",
    },
  },
  // ENG-7186: new in this release and it deletes data, so scheduled only once the release is activated
  // (older replicas have no handler). Bounded per tick and idempotent, so an overlap is harmless.
  workflowRunRetention: {
    requiresReleaseActivation: true,
    handler: processWorkflowRunRetentionJob,
    job: recurringJobs.workflowRunRetention,
    schedule: {
      everyMs: WORKFLOW_RUN_RETENTION_INTERVAL_MS,
      kind: "every",
    },
  },
  // ENG-7795: new in this release, so scheduled only once the release is activated: a server of the
  // previous release never receives a tick job (spec 5.4, "Rolling upgrade"). Each firing is its own
  // guarded transaction, so an overlapping or retried tick is harmless.
  workflowScheduleTick: {
    requiresReleaseActivation: true,
    handler: processWorkflowScheduleTickJob,
    job: recurringJobs.workflowScheduleTick,
    schedule: {
      everyMs: WORKFLOW_SCHEDULE_TICK_INTERVAL_MS,
      kind: "every",
    },
  },
  workflowsUsageSnapshot: {
    handler: processWorkflowsUsageSnapshotJob,
    job: recurringJobs.workflowsUsageSnapshot,
    schedule: {
      cronPattern: WORKFLOWS_USAGE_SNAPSHOT_DAILY_CRON_PATTERN,
      kind: "cron",
      timeZone: WORKFLOWS_USAGE_SNAPSHOT_TIME_ZONE,
    },
  },
};

export const RECURRING_JOB_REGISTRATIONS: readonly RecurringJobRegistration[] = Object.values(
  RECURRING_JOB_REGISTRATIONS_BY_KEY
);

/** Handler overrides for every job whose real implementation lives in this app. */
export const getJobHandlerOverrides = (): JobHandlerOverrides => ({
  [ONE_SHOT_JOB_NAMES.attachmentExport]:
    toJobHandlerOverride<TAttachmentExportJobData>(processAttachmentExportJob),
  [ONE_SHOT_JOB_NAMES.feedbackSourceImport]: toJobHandlerOverride<TFeedbackSourceImportJobData>(
    processFeedbackSourceImportJob
  ),
  [ONE_SHOT_JOB_NAMES.responsePipeline]:
    toJobHandlerOverride<TResponsePipelineJobData>(processResponsePipelineJob),
  [ONE_SHOT_JOB_NAMES.twoFactorSessionRevocation]: toJobHandlerOverride<TTwoFactorSessionRevocationJobData>(
    processTwoFactorSessionRevocationJob
  ),
  [ONE_SHOT_JOB_NAMES.webhookDelivery]:
    toJobHandlerOverride<TWebhookDeliveryJobData>(processWebhookDeliveryJob),
  [ONE_SHOT_JOB_NAMES.workflowRun]: toJobHandlerOverride<TWorkflowRunJobData>(processWorkflowRunJob),
  [ONE_SHOT_JOB_NAMES.workflowHttpRequestDelivery]: toJobHandlerOverride<TWorkflowHttpRequestDeliveryJobData>(
    processWorkflowHttpRequestDeliveryJob
  ),
  ...Object.fromEntries(
    RECURRING_JOB_REGISTRATIONS.map((registration) => [
      registration.job.name,
      toJobHandlerOverride(registration.handler),
    ])
  ),
});
