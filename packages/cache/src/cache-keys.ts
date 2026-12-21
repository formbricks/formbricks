import { type CacheKey, type CustomCacheNamespace } from "@/types/keys";
import { makeCacheKey } from "./utils/key";

const taggedDay = (day: string): string => {
  if (!day) throw new Error("Invalid Cache key: Parts cannot be empty");
  return `{${day}}`;
};

/**
 * Enterprise-grade cache key generator following industry best practices
 * Pattern: fb:\{resource\}:\{identifier\}:\{subResource\}
 *
 * Benefits:
 * - Clear namespace hierarchy (fb = formbricks)
 * - Collision-proof across workspaces
 * - Easy debugging and monitoring
 * - Predictable invalidation patterns
 * - Multi-tenant safe
 * - Type-safe with branded CacheKey type
 */

export const createCacheKey = {
  // Workspace-related keys
  workspace: {
    state: (workspaceId: string): CacheKey => makeCacheKey("env", workspaceId, "state"),
    /** The Targeting list SDK Core reads (ADR 0101). Cleared wherever `state` is. */
    targeting: (workspaceId: string): CacheKey => makeCacheKey("env", workspaceId, "targeting"),
    /**
     * One app survey as SDK Core fetches it when it shows (ADR 0101), or the 404 for an id that isn't one.
     * Never cleared: it expires after 60 s, no later than the CDN copy of the response does.
     */
    appSurvey: (workspaceId: string, surveyId: string): CacheKey =>
      makeCacheKey("env", workspaceId, "survey", surveyId),
    config: (workspaceId: string): CacheKey => makeCacheKey("env", workspaceId, "config"),
    segments: (workspaceId: string): CacheKey => makeCacheKey("env", workspaceId, "segments"),
    languages: (workspaceId: string): CacheKey => makeCacheKey("env", workspaceId, "languages"),
    /**
     * Which of the creatives a client events request names it may count for (ENG-4000), keyed by the
     * workspace id the SDK sends and a hash of the set of creative ids.
     */
    creativeIds: (workspaceId: string, creativeIdsHash: string): CacheKey =>
      makeCacheKey("env", workspaceId, "creative-ids", creativeIdsHash),
  },

  // Creative counters (ENG-4000): one UTC day's running totals, which the flush job copies to
  // Postgres, and the sets of creatives with totals not yet copied. Counters, not a cache: they carry a
  // TTL of about two days and are never invalidated.
  creativeStats: {
    // Redis Cluster requires every key in a Lua call to share one hash slot. Each script handles
    // one UTC day, so keep that day's pending/flushing sets and creative hashes in the same slot.
    devices: (day: string, creativeId: string): CacheKey =>
      makeCacheKey("creative-stats", taggedDay(day), creativeId, "devices"),
    pages: (day: string, creativeId: string): CacheKey =>
      makeCacheKey("creative-stats", taggedDay(day), creativeId, "pages"),
    pending: (day: string): CacheKey => makeCacheKey("creative-stats", taggedDay(day), "pending"),
    flushing: (day: string): CacheKey => makeCacheKey("creative-stats", taggedDay(day), "flushing"),
    // Read for the two-day counter TTL after upgrading from the untagged format. Old workers may
    // still write these during a rolling deployment on standalone Redis.
    legacyDevices: (day: string, creativeId: string): CacheKey =>
      makeCacheKey("creative-stats", day, creativeId, "devices"),
    legacyPages: (day: string, creativeId: string): CacheKey =>
      makeCacheKey("creative-stats", day, creativeId, "pages"),
    legacyPending: (day: string): CacheKey => makeCacheKey("creative-stats", day, "pending"),
    legacyFlushing: (day: string): CacheKey => makeCacheKey("creative-stats", day, "flushing"),
  },

  // Organization-related keys
  organization: {
    billing: (organizationId: string): CacheKey => makeCacheKey("org", organizationId, "billing"),
    // Single-flight lock so only one process refreshes an org's stale billing snapshot at a time.
    billingSyncLock: (organizationId: string): CacheKey =>
      makeCacheKey("org", organizationId, "billing-sync-lock"),
    // Responses counted in one usage cycle, keyed by the cycle start (epoch ms) so a new cycle never reads the
    // previous cycle's total (ENG-3789).
    monthlyResponseCount: (organizationId: string, cycleStart: string): CacheKey =>
      makeCacheKey("org", organizationId, "monthly-response-count", cycleStart),
  },

  // License and enterprise features
  license: {
    status: (organizationId: string): CacheKey => makeCacheKey("license", organizationId, "status"),
    previous_result: (organizationId: string): CacheKey =>
      makeCacheKey("license", organizationId, "previous_result"),
    fetch_lock: (organizationId: string): CacheKey => makeCacheKey("license", organizationId, "fetch_lock"),
  },

  // Custom CSS (ENG-2949, ENG-3552)
  customCss: {
    /**
     * Output of reprocessing stored source under the current processor. Keyed by the processor version and
     * a hash of the source, so a processor or policy change can never be answered from an older entry.
     */
    reprocessed: (scope: "workspace" | "survey", processorVersion: number, sourceHash: string): CacheKey =>
      makeCacheKey("custom-css", scope, `v${String(processorVersion)}`, sourceHash),
  },

  // Integration-related keys
  integration: {
    // ENG-3907: serializes the header read, header write and row append on one Google spreadsheet across
    // workers and replicas, so two responses cannot both extend the header from the same stale read.
    googleSheetWriteLock: (spreadsheetId: string): CacheKey =>
      makeCacheKey("integration", "google-sheets", spreadsheetId, "write-lock"),
  },

  // Response-related keys
  response: {
    // ENG-3774: the welcome-card count on public link pages, cached for 60 s and never invalidated. A
    // caller that needs the exact count must not read it from here.
    countBySurveyId: (surveyId: string): CacheKey => makeCacheKey("response", surveyId, "count"),
    // ENG-7959: a running count of a survey's responses for PostHog milestone events. A counter, not a
    // cache: seeded once from the response count, incremented per response, expires 30 days after the
    // last one. Never use it where the exact count matters.
    postHogResponseCount: (surveyId: string): CacheKey => makeCacheKey("response", surveyId, "posthog-count"),
  },

  // Hub-related keys
  hub: {
    feedbackRecordTenant: (recordId: string): CacheKey =>
      makeCacheKey("hub", recordId, "feedback_record_tenant"),
    // Set only once a feedback directory (a Hub tenant) is known to have records (ENG-3794).
    hasFeedbackRecords: (directoryId: string): CacheKey =>
      makeCacheKey("hub", directoryId, "has_feedback_records"),
    // The enrichment-status aggregate across a workspace's directories, kept a few seconds so the tabs polling
    // it share one Hub count (ENG-8010). Never invalidated: it expires within the client's poll interval.
    enrichmentStatus: (workspaceId: string): CacheKey =>
      makeCacheKey("hub", workspaceId, "enrichment_status"),
    // The topic labels of a Feedback Directory's active taxonomy, as chart fields offer them (ENG-6989).
    directoryTopicLabels: (directoryId: string): CacheKey =>
      makeCacheKey("hub", directoryId, "directory_topic_labels"),
  },

  // PostHog (ENG-3790): a feature flag's evaluated variant, cached for a few minutes so a page render that
  // reads it doesn't call PostHog's /flags endpoint each time. Keyed by every input of the evaluation, so a
  // different user or group never reads another's variant.
  posthog: {
    featureFlag: (
      flagKey: string,
      distinctId: string,
      groups?: { organizationId?: string; workspaceId?: string }
    ): CacheKey =>
      makeCacheKey(
        "posthog",
        "feature-flag",
        flagKey,
        distinctId,
        ...(groups?.organizationId ? ["org", groups.organizationId] : []),
        ...(groups?.workspaceId ? ["ws", groups.workspaceId] : [])
      ),
  },

  // Two-factor authentication (ENG-7727): one lock per user around each whole enrollment, confirmation and
  // removal, so two of them can't interleave their writes. The removal proof lets a session retry turning 2FA
  // off with the backup code a failed removal already spent (ENG-1825).
  twoFactor: {
    operationLock: (userId: string): CacheKey => makeCacheKey("two_factor", userId, "operation_lock"),
    removalProof: (userId: string): CacheKey => makeCacheKey("two_factor", userId, "removal_proof"),
  },

  // Rate limiting and security
  rateLimit: {
    core: (namespace: string, identifier: string, windowStart: number): CacheKey =>
      makeCacheKey("rate_limit", namespace, identifier, String(windowStart)),
    // A sorted set of the operations a principal has running now, for a limit on how many run at once.
    inFlight: (namespace: string, identifier: string): CacheKey =>
      makeCacheKey("rate_limit", namespace, identifier, "in_flight"),
  },

  // Survey import (ENG-6850): an `Idempotency-Key` the import dialog sent with a create, scoped to the
  // user who sent it and hashed, mapped to the request it was first used for and the survey it created.
  // Not a cache: it lives 24 hours and is never invalidated.
  surveyImport: {
    idempotency: (userId: string, keyHash: string): CacheKey =>
      makeCacheKey("survey_import", userId, "idempotency", keyHash),
  },

  // Historical feedback import (ENG-7975): where a background import job stopped (its response cursor and
  // running totals), keyed by the job's id so a retried or handed-over job continues from there. Not a
  // cache: it expires a day after the last page and is deleted once the import finishes.
  feedbackSource: {
    importProgress: (jobId: string): CacheKey => makeCacheKey("feedback_source_import", jobId, "progress"),
  },

  // Custom keys with validation
  custom: (namespace: CustomCacheNamespace, identifier: string, subResource?: string): CacheKey => {
    return subResource !== undefined
      ? makeCacheKey(namespace, identifier, subResource)
      : makeCacheKey(namespace, identifier);
  },
};
