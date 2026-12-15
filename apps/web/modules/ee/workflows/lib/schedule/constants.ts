/**
 * The Schedule trigger's tick (spec 5.4, ADR 0083). Constants in code, not settings: one recurring job a
 * minute takes the due schedules oldest first, 250 at a time, and stops after about 20 seconds, because a
 * server that is stopping gives a job 30. What is left stays due for the next minute.
 */
export const WORKFLOW_SCHEDULE_TICK_INTERVAL_MS = 60_000;
export const WORKFLOW_SCHEDULE_TICK_BATCH_SIZE = 250;
export const WORKFLOW_SCHEDULE_TICK_TIME_BUDGET_MS = 20_000;
