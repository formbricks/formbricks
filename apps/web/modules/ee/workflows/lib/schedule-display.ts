import type { TFunction } from "i18next";
import {
  type TWorkflowRunSummary,
  type TWorkflowSchedule,
  type TWorkflowScheduleDay,
  type TWorkflowTriggerNode,
  type TWorkflowTriggerRunPayload,
  WORKFLOW_SCHEDULE_DAYS,
  ZWorkflowSchedule,
  padClockNumber,
} from "@formbricks/workflows";
import { formatDateForDisplay, formatDateTimeForDisplay, formatTimeAmount } from "@/lib/utils/datetime";
import { RUN_TIME_OPTIONS } from "@/modules/ee/workflows/lib/runs-view";

/**
 * How the Schedule trigger reads in the editor and the Runs view (spec 5.4, ENG-7769 mock). Pure, so it
 * is tested here; the panel and the run rows only render what it returns.
 */

/**
 * A run counts as late when the tick found its firing after this long: it ran once Formbricks was back.
 * The tick runs every minute, so an on-time firing is found within about one; a run that only waited in
 * the queue was found on time and is not late.
 */
export const WORKFLOW_SCHEDULE_LATE_AFTER_MS = 2 * 60_000;

/** 2024-01-01 was a Monday: a fixed date per weekday, for naming the days in the user's locale. */
const MONDAY_UTC = Date.UTC(2024, 0, 1);

export interface TWeekdayOption {
  value: TWorkflowScheduleDay;
  short: string;
  long: string;
}

/** The seven day toggles, Monday first, named by the locale (the app's default when none is given). */
export const getWeekdayOptions = (locale?: string): TWeekdayOption[] =>
  WORKFLOW_SCHEDULE_DAYS.map((value, index) => {
    const day = new Date(MONDAY_UTC + index * 24 * 60 * 60 * 1000);
    return {
      value,
      short: formatDateForDisplay(day, locale, { weekday: "short", timeZone: "UTC" }),
      long: formatDateForDisplay(day, locale, { weekday: "long", timeZone: "UTC" }),
    };
  });

/** The first minutes of the hour an "every N minutes" schedule runs at: ":00, :10, :20, :30…". */
export const getScheduleMinuteMarks = (minutes: number): string => {
  const marks: string[] = [];
  for (let minute = 0; minute < 60; minute += minutes) marks.push(`:${padClockNumber(minute)}`);
  return marks.length > 4 ? `${marks.slice(0, 4).join(", ")}…` : marks.join(", ");
};

/** "Every 15 minutes", "Every hour at :05", "Mon, Wed at 09:00", "Every day at 07:30". */
export const getScheduleSummary = (schedule: TWorkflowSchedule, t: TFunction, locale?: string): string => {
  const { type } = schedule;
  switch (type) {
    case "every_n_minutes":
      return t("workspace.workflows.schedule_summary_every_n_minutes", { minutes: schedule.minutes });
    case "every_hour":
      return t("workspace.workflows.schedule_summary_every_hour", {
        minute: padClockNumber(schedule.minute),
      });
    case "days_of_week": {
      if (schedule.days.length === 0) return t("workspace.workflows.schedule_summary_no_days");
      if (schedule.days.length === WORKFLOW_SCHEDULE_DAYS.length) {
        return t("workspace.workflows.schedule_summary_every_day", { time: schedule.time });
      }
      const days = getWeekdayOptions(locale)
        .filter((day) => schedule.days.includes(day.value))
        .map((day) => day.short)
        .join(", ");
      return t("workspace.workflows.schedule_summary_days", { days, time: schedule.time });
    }
  }
  throw new Error("Unhandled workflow schedule type", { cause: type satisfies never });
};

/** "Next run" (spec 5.4): when the API says the schedule fires next, on the trigger zone's clock. */
export const formatNextRun = (nextRunAt: string, timeZone: string, locale: string): string =>
  formatDateTimeForDisplay(new Date(nextRunAt), locale, { ...RUN_TIME_OPTIONS, weekday: "short", timeZone });

/**
 * The Schedule trigger's canvas card: "Mon at 09:00 · Europe/Berlin", with "Next run: …" while the
 * workflow is enabled (only then does the API return `nextRunAt`). Undefined for other triggers.
 */
export const getScheduleTriggerSummary = (
  trigger: TWorkflowTriggerNode | null,
  nextRunAt: string | null,
  t: TFunction,
  locale: string
): string | undefined => {
  if (trigger?.triggerType !== "schedule") return undefined;
  const { schedule, timeZone } = trigger.config;
  const summary = `${getScheduleSummary(schedule, t, locale)} · ${timeZone}`;
  if (!nextRunAt) return summary;
  return `${summary} · ${t("workspace.workflows.schedule_next_run")} ${formatNextRun(nextRunAt, timeZone, locale)}`;
};

const SCHEDULED_AT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/;

/**
 * A scheduled time as the trigger's zone shows it, read from the timestamp's own wall clock (it carries
 * that zone's offset), never converted to the browser's zone: "Dec 4, 7:10 AM", or "07:10" for `time`.
 */
export const formatScheduledTime = (
  scheduledAt: string,
  locale: string,
  form: "datetime" | "time" = "datetime"
): string => {
  const match = SCHEDULED_AT.exec(scheduledAt);
  if (!match) return scheduledAt;
  const [, year, month, day, hour, minute] = match;
  if (form === "time") return `${hour}:${minute}`;
  const wall = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute)));
  return formatDateTimeForDisplay(wall, locale, { ...RUN_TIME_OPTIONS, timeZone: "UTC" });
};

/**
 * What run detail's summary says about a Schedule run: its scheduled time with the trigger's zone (the
 * fetched detail carries it), the note on a skipped or late firing, and which time a Test run used.
 */
export const getRunScheduleSummary = (
  run: TWorkflowRunSummary & { triggerPayload?: TWorkflowTriggerRunPayload },
  t: TFunction,
  locale: string
): { scheduledAt: string | null; note: string | null; testRunNote: string | null } => {
  if (!run.scheduledAt) return { scheduledAt: null, note: null, testRunNote: null };
  const timeZone = run.triggerPayload?.type === "schedule" ? run.triggerPayload.timeZone : null;
  const time = formatScheduledTime(run.scheduledAt, locale);
  return {
    scheduledAt: timeZone ? `${time} (${timeZone})` : time,
    note: getRunScheduleNote(run, "long", t, locale),
    testRunNote:
      run.isDryRun && timeZone ? t("workspace.workflows.test_run_schedule_used", { time, timeZone }) : null,
  };
};

/** "58 minutes" or "3 hours", in the locale's words. */
const formatLateBy = (ms: number, locale: string): string => {
  const minutes = Math.round(ms / 60_000);
  return minutes >= 120
    ? formatTimeAmount(Math.round(minutes / 60), "hour", locale, "long")
    : formatTimeAmount(minutes, "minute", locale, "long");
};

/** Whether the tick found this run's firing late, because Formbricks was not running at its time. */
const isLateScheduledRun = (run: TWorkflowRunSummary): run is TWorkflowRunSummary & { scheduledAt: string } =>
  run.scheduledAt !== null &&
  run.status !== "skipped" &&
  !run.isDryRun &&
  new Date(run.createdAt).getTime() - new Date(run.scheduledAt).getTime() > WORKFLOW_SCHEDULE_LATE_AFTER_MS;

/**
 * What a Schedule run's row (`short`) and its run detail (`long`) say about its firing: why a skipped
 * firing started no run, or that a run started late. Null for every other run.
 */
export const getRunScheduleNote = (
  run: TWorkflowRunSummary,
  length: "short" | "long",
  t: TFunction,
  locale: string
): string | null => {
  const { skip } = run;
  if (skip?.reason === "previous_run_unfinished") {
    if (length === "short") return t("workspace.workflows.run_skipped_previous_unfinished");
    return skip.previousScheduledAt
      ? t("workspace.workflows.run_skipped_previous_unfinished_detail", {
          time: formatScheduledTime(skip.previousScheduledAt, locale, "time"),
        })
      : t("workspace.workflows.run_skipped_previous_unfinished_detail_unknown");
  }
  if (skip?.reason === "not_running") {
    if (length === "short") return t("workspace.workflows.run_skipped_not_running", { count: skip.count });
    const detail = t("workspace.workflows.run_skipped_not_running_detail", {
      count: skip.count,
      first: formatScheduledTime(skip.firstScheduledAt, locale),
      last: formatScheduledTime(skip.lastScheduledAt, locale),
    });
    return skip.previousScheduledAt
      ? `${detail} ${t("workspace.workflows.run_skipped_not_running_detail_previous", {
          time: formatScheduledTime(skip.previousScheduledAt, locale, "time"),
        })}`
      : detail;
  }
  if (!isLateScheduledRun(run)) return null;
  const time = formatScheduledTime(run.scheduledAt, locale, "time");
  if (length === "short") return t("workspace.workflows.run_started_late", { time });
  const startedAt = new Date(run.startedAt ?? run.createdAt).getTime();
  return t("workspace.workflows.run_started_late_detail", {
    duration: formatLateBy(startedAt - new Date(run.scheduledAt).getTime(), locale),
    time,
  });
};

/** Ignore invalid drafts so clearing or partially typing a time never changes the schedule. */
export const getScheduleWithTime = (
  schedule: Extract<TWorkflowSchedule, { type: "days_of_week" }>,
  time: string
) => {
  const next = { ...schedule, time };
  return ZWorkflowSchedule.safeParse(next).success ? next : null;
};
