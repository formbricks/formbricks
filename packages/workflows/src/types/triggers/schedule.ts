import { z } from "zod";
import { WORKFLOW_TIME_ZONE_MAX_LENGTH, isKnownWorkflowTimeZone } from "../../schedule/time-zone";
import { ZWorkflowNodeBase } from "../common";
import { WORKFLOW_TRIGGERS } from "./enum";

/**
 * The Schedule trigger's limits (ADR 0083, 0085). Constants, not settings: the shortest interval is
 * 10 minutes, so one workflow fires at most 144 times a day.
 */
export const WORKFLOW_SCHEDULE_LIMITS = {
  /** The values "Every N minutes" takes; each divides the hour, so runs fall on the clock. */
  minuteIntervals: [10, 15, 20, 30] as const,
  /** Enabled workflows with a Schedule trigger per workspace, checked in the enable transaction. */
  maxEnabledPerWorkspace: 50,
} as const;

/**
 * Run states of a schedule's last run that keep its next firing from starting a run (ADR 0084): a
 * schedule never has more than one run outstanding.
 */
export const WORKFLOW_SCHEDULE_BLOCKING_RUN_STATUSES = ["queued", "running"] as const;

/** Days of the week, in the order the editor shows them. */
export const WORKFLOW_SCHEDULE_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export const ZWorkflowScheduleDay = z.enum(WORKFLOW_SCHEDULE_DAYS);
export type TWorkflowScheduleDay = z.infer<typeof ZWorkflowScheduleDay>;

const ZEveryNMinutes = z
  .object({
    type: z.literal("every_n_minutes"),
    minutes: z
      .literal(WORKFLOW_SCHEDULE_LIMITS.minuteIntervals)
      .describe("10, 15, 20 or 30. Runs fall on the clock: at :00, :10, :20 and so on of each hour."),
  })
  .strict();

const ZEveryHour = z
  .object({
    type: z.literal("every_hour"),
    minute: z.number().int().min(0).max(59).describe("The minute of every hour, 0 to 59."),
  })
  .strict();

const ZDaysOfWeek = z
  .object({
    type: z.literal("days_of_week"),
    // A draft may save with no day while the author picks them; enabling needs one (document.ts).
    days: z
      .array(ZWorkflowScheduleDay)
      .max(WORKFLOW_SCHEDULE_DAYS.length)
      .refine((days) => new Set(days).size === days.length, { error: "Each day may be chosen once" })
      .describe("One to seven different days: mon, tue, wed, thu, fri, sat, sun. All seven runs daily."),
    time: z
      .string()
      .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, {
        error: "Use hours and minutes on the 24-hour clock, e.g. 08:00",
      })
      .describe("Time of day on the 24-hour clock, such as 08:00."),
  })
  .strict();

export const ZWorkflowSchedule = z
  .discriminatedUnion("type", [ZEveryNMinutes, ZEveryHour, ZDaysOfWeek])
  .describe("One schedule of one of three kinds. There is no cron expression.");
export type TWorkflowSchedule = z.infer<typeof ZWorkflowSchedule>;

export const ZWorkflowScheduleTimeZone = z
  .string()
  .max(WORKFLOW_TIME_ZONE_MAX_LENGTH)
  .refine(isKnownWorkflowTimeZone, { error: "Use a time zone name the server knows, such as Europe/Berlin" })
  .describe("IANA time zone name, such as Europe/Berlin. The schedule follows the clock in this zone.");

export const ZScheduleTriggerConfig = z
  .object({
    timeZone: ZWorkflowScheduleTimeZone,
    schedule: ZWorkflowSchedule,
  })
  .strict();
export type TScheduleTriggerConfig = z.infer<typeof ZScheduleTriggerConfig>;

export const ZWorkflowScheduleTriggerNode = ZWorkflowNodeBase.extend({
  type: z.literal("trigger"),
  triggerType: z.literal(WORKFLOW_TRIGGERS.SCHEDULE),
  config: ZScheduleTriggerConfig,
});
export type TWorkflowScheduleTriggerNode = z.infer<typeof ZWorkflowScheduleTriggerNode>;

/** Enable's message for a weekday schedule with no day chosen (mock wording). */
export const WORKFLOW_SCHEDULE_NO_DAYS_MESSAGE = "Choose at least one day of the week.";

/** Why a firing started no run (ADR 0084). */
export const ZWorkflowScheduleSkipReason = z.enum(["previous_run_unfinished", "not_running"]);
export type TWorkflowScheduleSkipReason = z.infer<typeof ZWorkflowScheduleSkipReason>;

const ZScheduledTimestamp = z.iso.datetime({ offset: true });

/**
 * What a skipped run keeps: its reason, how many firings it stands for, and their first and last
 * scheduled time. `previousScheduledAt` is the scheduled time of the run before them: the one that had
 * not finished, or the late run that came back first after an outage.
 */
export const ZWorkflowScheduleSkip = z.object({
  reason: ZWorkflowScheduleSkipReason,
  count: z.number().int().positive(),
  firstScheduledAt: ZScheduledTimestamp,
  lastScheduledAt: ZScheduledTimestamp,
  previousScheduledAt: ZScheduledTimestamp.optional(),
});
export type TWorkflowScheduleSkip = z.infer<typeof ZWorkflowScheduleSkip>;

/**
 * What a firing captured (ADR 0086): its scheduled time with the trigger zone's offset and that day's
 * date, which the run reads as `schedule.scheduledAt` and `schedule.date`. A skipped run adds `skip`.
 */
export const ZWorkflowScheduleTriggerPayload = z
  .object({
    type: z.literal(WORKFLOW_TRIGGERS.SCHEDULE),
    workspaceId: z.cuid2(),
    scheduledAt: ZScheduledTimestamp,
    date: z.iso.date(),
    timeZone: z.string().min(1),
    skip: ZWorkflowScheduleSkip.optional(),
  })
  .describe("Runtime payload captured when a Schedule trigger fires.");
export type TWorkflowScheduleTriggerPayload = z.infer<typeof ZWorkflowScheduleTriggerPayload>;
