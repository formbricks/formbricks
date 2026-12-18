import { env } from "@/lib/env";

export { SURVEY_ARCHIVE_RETENTION_DAYS } from "./retention-days";

// Number of archived surveys purged per DB round-trip.
export const SURVEY_ARCHIVE_PURGE_BATCH_SIZE = 100;

// Rows (responses, then displays) one statement deletes while purging a survey: bounds each statement's
// cascade to tag links, quota links and workflow runs, so no purge runs one huge delete.
export const SURVEY_PURGE_ROW_BATCH_SIZE = 1000;
// Backstop on those batches per table and run (10M rows at 1,000 a batch): a survey still filling up after
// that stays marked and is finished by the next run.
export const SURVEY_PURGE_MAX_ROW_BATCHES = 10_000;
// Survey invites one statement deletes, on every survey delete (ENG-7803). Larger than the response batch:
// an unanswered invite cascades to nothing, and an answered one only to its response. 10M invites take 200
// statements, each well inside a second; the cap above still applies (500M invites).
export const SURVEY_INVITE_DELETE_BATCH_SIZE = 50_000;

// Daily at 01:30 in the same time zone as survey scheduling, offset from the scheduling job.
// Reuses the validated, server-only SURVEY_SCHEDULING_TIME_ZONE (single source of truth in
// apps/web/lib/env.ts), which already defaults to "Europe/Berlin".
export const SURVEY_ARCHIVE_PURGE_TIME_ZONE = env.SURVEY_SCHEDULING_TIME_ZONE;
export const SURVEY_ARCHIVE_PURGE_DAILY_CRON_PATTERN = "30 1 * * *";
