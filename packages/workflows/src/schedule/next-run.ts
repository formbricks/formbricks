import type { TScheduleTriggerConfig, TWorkflowScheduleDay } from "../types/triggers/schedule";
import { formatInstantWithOffset, formatWallDate, getInstantOfWallClock, getWallClock } from "./time-zone";

const MINUTE_MS = 60_000;

/** Bounds the walk to the next matching minute; each step lands on or past the target minute. */
const MAX_MINUTE_STEPS = 200;

/** `Date#getUTCDay()` order. */
const DAYS_BY_UTC_INDEX: readonly TWorkflowScheduleDay[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/**
 * The first instant after `after` whose local minute (in `timeZone`) passes `matches`. Starts at the next
 * whole minute and jumps by the minutes still missing on the local clock, then reads the clock again,
 * so a daylight saving change on the way is taken into account. Every N minutes and every hour keep
 * going in real time: the short day has 23 hourly runs, the long day 25.
 */
const nextLocalMinute = (
  after: Date,
  timeZone: string,
  minutesUntilMatch: (localMinute: number) => number
): Date => {
  let candidate = Math.floor(after.getTime() / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
  for (let step = 0; step < MAX_MINUTE_STEPS; step++) {
    const missing = minutesUntilMatch(getWallClock(new Date(candidate), timeZone).minute);
    if (missing === 0) return new Date(candidate);
    candidate += missing * MINUTE_MS;
  }
  throw new Error(`No scheduled time found after ${after.toISOString()} in ${timeZone}`);
};

/**
 * On days of the week at a time: the chosen local time on the next chosen day, in the trigger's zone. A
 * time the clock skips runs later by the gap; a time that comes twice runs at the first one only.
 */
const nextDayOfWeek = (
  after: Date,
  timeZone: string,
  days: readonly TWorkflowScheduleDay[],
  time: string
): Date => {
  const [hour, minute] = time.split(":").map(Number);
  const today = getWallClock(after, timeZone);
  const wantedDays = new Set(days);
  for (let offset = 0; offset <= 7; offset++) {
    const day = new Date(Date.UTC(today.year, today.month - 1, today.day + offset));
    const dayName = DAYS_BY_UTC_INDEX[day.getUTCDay()];
    if (!wantedDays.has(dayName)) continue;
    const instant = getInstantOfWallClock(
      {
        year: day.getUTCFullYear(),
        month: day.getUTCMonth() + 1,
        day: day.getUTCDate(),
        hour,
        minute,
        second: 0,
      },
      timeZone
    );
    if (instant > after) return instant;
  }
  throw new Error(`No scheduled time found after ${after.toISOString()} in ${timeZone}`);
};

/**
 * The next scheduled time of a schedule strictly after `after` (ADR 0085). On the clock: it follows from
 * the schedule and `after` alone, so a workflow runs at the same times after being disabled and enabled
 * again. Pure: no database, no clock of its own.
 */
export const getNextScheduledTime = (config: TScheduleTriggerConfig, after: Date): Date => {
  const { schedule, timeZone } = config;
  switch (schedule.type) {
    case "every_n_minutes":
      return nextLocalMinute(after, timeZone, (minute) => {
        const past = minute % schedule.minutes;
        return past === 0 ? 0 : schedule.minutes - past;
      });
    case "every_hour":
      return nextLocalMinute(after, timeZone, (minute) => (schedule.minute - minute + 60) % 60);
    case "days_of_week":
      return nextDayOfWeek(after, timeZone, schedule.days, schedule.time);
  }
  const unhandledSchedule: never = schedule;
  throw new Error(`Unhandled schedule type: ${String((unhandledSchedule as { type: unknown }).type)}`);
};

/** What a run reads as `schedule.scheduledAt` and `schedule.date` (ADR 0086). */
export const toScheduleVariables = (
  scheduledAt: Date,
  timeZone: string
): { scheduledAt: string; date: string } => ({
  scheduledAt: formatInstantWithOffset(scheduledAt, timeZone),
  date: formatWallDate(getWallClock(scheduledAt, timeZone)),
});

export interface TMissedFirings {
  /** The firings after the due one that had passed by `now`, dropped as one skipped row; null if none. */
  dropped: { count: number; first: Date; last: Date } | null;
  /** The first scheduled time after `now`: where the schedule goes on. */
  next: Date;
}

/**
 * For a firing due at `dueAt` and found at `now` (ADR 0084): the later firings that passed while no tick
 * ran, which are dropped, and the next future time. A firing found on time drops nothing.
 */
export const summarizeMissedFirings = (
  config: TScheduleTriggerConfig,
  dueAt: Date,
  now: Date
): TMissedFirings => {
  let count = 0;
  let first: Date | null = null;
  let last: Date | null = null;
  let cursor = getNextScheduledTime(config, dueAt);
  while (cursor <= now) {
    count += 1;
    first ??= cursor;
    last = cursor;
    cursor = getNextScheduledTime(config, cursor);
  }
  return {
    dropped: first && last ? { count, first, last } : null,
    next: cursor,
  };
};
