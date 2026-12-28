import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import type {
  TWorkflowRunSummary,
  TWorkflowSchedule,
  TWorkflowTriggerNode,
  TWorkflowTriggerRunPayload,
} from "@formbricks/workflows";
import {
  formatScheduledTime,
  getRunScheduleNote,
  getRunScheduleSummary,
  getScheduleMinuteMarks,
  getScheduleSummary,
  getScheduleTriggerSummary,
  getScheduleWithTime,
  getWeekdayOptions,
} from "./schedule-display";

/** Echoes the key and its values, so a test reads which text and which values a helper picked. */
const t = ((key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${JSON.stringify(values)}` : key) as unknown as TFunction;

const summary = (overrides: Partial<TWorkflowRunSummary>): TWorkflowRunSummary => ({
  id: "cm9zr5run000000000000000a",
  workflowId: "cm9zr4t2b000208l8h2m1aq3c",
  workspaceId: "cm9zr4mps000008l8btfy1vtz",
  workflowVersionId: null,
  status: "completed",
  isDryRun: false,
  triggerType: "schedule",
  surveyId: null,
  responseId: null,
  error: null,
  attempt: 1,
  createdAt: "2026-12-04T06:00:20.000Z",
  updatedAt: "2026-12-04T06:01:00.000Z",
  startedAt: "2026-12-04T06:00:21.000Z",
  finishedAt: "2026-12-04T06:01:00.000Z",
  queuedReason: null,
  scheduledAt: "2026-12-04T07:00:00+01:00",
  skip: null,
  ...overrides,
});

describe("getScheduleSummary", () => {
  test("names each kind as the canvas card shows it", () => {
    expect(getScheduleSummary({ type: "every_n_minutes", minutes: 15 }, t, "en-US")).toBe(
      'workspace.workflows.schedule_summary_every_n_minutes {"minutes":15}'
    );
    expect(getScheduleSummary({ type: "every_hour", minute: 5 }, t, "en-US")).toBe(
      'workspace.workflows.schedule_summary_every_hour {"minute":"05"}'
    );
    expect(
      getScheduleSummary({ type: "days_of_week", days: ["wed", "mon"], time: "09:00" }, t, "en-US")
    ).toBe('workspace.workflows.schedule_summary_days {"days":"Mon, Wed","time":"09:00"}');
    expect(
      getScheduleSummary(
        { type: "days_of_week", days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], time: "07:30" },
        t,
        "en-US"
      )
    ).toBe('workspace.workflows.schedule_summary_every_day {"time":"07:30"}');
    expect(getScheduleSummary({ type: "days_of_week", days: [], time: "07:30" }, t, "en-US")).toBe(
      "workspace.workflows.schedule_summary_no_days"
    );
  });
});

describe("getScheduleMinuteMarks", () => {
  test("lists the first four minutes of the hour a schedule runs at", () => {
    expect(getScheduleMinuteMarks(10)).toBe(":00, :10, :20, :30…");
    expect(getScheduleMinuteMarks(15)).toBe(":00, :15, :30, :45");
    expect(getScheduleMinuteMarks(30)).toBe(":00, :30");
  });
});

describe("getWeekdayOptions", () => {
  test("Monday first, named in the locale", () => {
    expect(getWeekdayOptions("en-US").map((day) => [day.value, day.short])).toEqual([
      ["mon", "Mon"],
      ["tue", "Tue"],
      ["wed", "Wed"],
      ["thu", "Thu"],
      ["fri", "Fri"],
      ["sat", "Sat"],
      ["sun", "Sun"],
    ]);
    expect(getWeekdayOptions("de-DE")[0]).toMatchObject({ long: "Montag" });
  });
});

describe("formatScheduledTime", () => {
  test("reads the wall clock of the trigger's zone from the offset, not the browser's zone", () => {
    expect(formatScheduledTime("2026-12-04T07:10:00+01:00", "en-US")).toBe("Dec 4, 7:10 AM");
    expect(formatScheduledTime("2026-12-04T07:10:00+01:00", "en-US", "time")).toBe("07:10");
  });

  test("shows a value that is not a scheduled time as it is", () => {
    expect(formatScheduledTime("soon", "en-US")).toBe("soon");
  });
});

describe("getScheduleTriggerSummary", () => {
  const trigger = {
    id: "trigger",
    type: "trigger",
    triggerType: "schedule",
    config: { timeZone: "Europe/Berlin", schedule: { type: "every_n_minutes", minutes: 15 } },
  } as unknown as TWorkflowTriggerNode;

  test("is undefined for a trigger that is not Schedule, and without a trigger", () => {
    const webhook = { ...trigger, triggerType: "webhook" } as unknown as TWorkflowTriggerNode;
    expect(getScheduleTriggerSummary(webhook, null, t, "en-US")).toBeUndefined();
    expect(getScheduleTriggerSummary(null, null, t, "en-US")).toBeUndefined();
  });

  test("names the schedule and its time zone, without a next run while the workflow is not enabled", () => {
    expect(getScheduleTriggerSummary(trigger, null, t, "en-US")).toBe(
      'workspace.workflows.schedule_summary_every_n_minutes {"minutes":15} · Europe/Berlin'
    );
  });

  test("adds the next run on the trigger zone's clock, not the browser's", () => {
    expect(getScheduleTriggerSummary(trigger, "2026-12-07T08:00:00.000Z", t, "en-US")).toBe(
      'workspace.workflows.schedule_summary_every_n_minutes {"minutes":15} · Europe/Berlin · workspace.workflows.schedule_next_run Mon, Dec 7, 9:00 AM'
    );
  });
});

describe("getRunScheduleSummary", () => {
  const schedulePayload = {
    type: "schedule",
    workspaceId: "cm9zr4mps000008l8btfy1vtz",
    scheduledAt: "2026-12-04T07:00:00+01:00",
    date: "2026-12-04",
    timeZone: "Europe/Berlin",
    triggeredAt: "2026-12-04T06:00:20.000Z",
  } as TWorkflowTriggerRunPayload;

  test("says nothing for a run that has no scheduled time", () => {
    expect(getRunScheduleSummary(summary({ scheduledAt: null }), t, "en-US")).toEqual({
      scheduledAt: null,
      note: null,
      testRunNote: null,
    });
  });

  test("shows the scheduled time with the trigger's zone, and no Test run note on a real run", () => {
    expect(getRunScheduleSummary({ ...summary({}), triggerPayload: schedulePayload }, t, "en-US")).toEqual({
      scheduledAt: "Dec 4, 7:00 AM (Europe/Berlin)",
      note: null,
      testRunNote: null,
    });
  });

  test("a Test run says which scheduled time it used", () => {
    const run = { ...summary({ isDryRun: true }), triggerPayload: schedulePayload };
    expect(getRunScheduleSummary(run, t, "en-US").testRunNote).toBe(
      'workspace.workflows.test_run_schedule_used {"time":"Dec 4, 7:00 AM","timeZone":"Europe/Berlin"}'
    );
  });

  test("shows the time alone when the run's detail carries no zone", () => {
    const result = getRunScheduleSummary({ ...summary({ isDryRun: true }) }, t, "en-US");
    expect(result).toMatchObject({ scheduledAt: "Dec 4, 7:00 AM", testRunNote: null });
  });

  test("carries the note of a late run in its long form", () => {
    const late = summary({ createdAt: "2026-12-04T06:58:00.000Z", startedAt: "2026-12-04T06:58:02.000Z" });
    expect(getRunScheduleSummary(late, t, "en-US").note).toContain("run_started_late_detail");
  });
});

describe("getRunScheduleNote", () => {
  test("a run of another trigger, or a Schedule run on time, has none", () => {
    expect(
      getRunScheduleNote(summary({ triggerType: "webhook", scheduledAt: null }), "short", t, "en-US")
    ).toBeNull();
    expect(getRunScheduleNote(summary({}), "short", t, "en-US")).toBeNull();
  });

  test("a firing skipped behind an unfinished run says so, naming that run's time in detail", () => {
    const skipped = summary({
      status: "skipped",
      startedAt: null,
      finishedAt: null,
      skip: {
        reason: "previous_run_unfinished",
        count: 1,
        firstScheduledAt: "2026-12-04T13:20:00+01:00",
        lastScheduledAt: "2026-12-04T13:20:00+01:00",
        previousScheduledAt: "2026-12-04T13:10:00+01:00",
      },
    });
    expect(getRunScheduleNote(skipped, "short", t, "en-US")).toBe(
      "workspace.workflows.run_skipped_previous_unfinished"
    );
    expect(getRunScheduleNote(skipped, "long", t, "en-US")).toBe(
      'workspace.workflows.run_skipped_previous_unfinished_detail {"time":"13:10"}'
    );
  });

  test("firings dropped while Formbricks was not running give their number, first and last time", () => {
    const skipped = summary({
      status: "skipped",
      skip: {
        reason: "not_running",
        count: 5,
        firstScheduledAt: "2026-12-04T07:10:00+01:00",
        lastScheduledAt: "2026-12-04T07:50:00+01:00",
        previousScheduledAt: "2026-12-04T07:00:00+01:00",
      },
    });
    expect(getRunScheduleNote(skipped, "short", t, "en-US")).toBe(
      'workspace.workflows.run_skipped_not_running {"count":5}'
    );
    expect(getRunScheduleNote(skipped, "long", t, "en-US")).toBe(
      'workspace.workflows.run_skipped_not_running_detail {"count":5,"first":"Dec 4, 7:10 AM","last":"Dec 4, 7:50 AM"} workspace.workflows.run_skipped_not_running_detail_previous {"time":"07:00"}'
    );
  });

  test("a run the tick found late says it started late, and by how much", () => {
    const late = summary({ createdAt: "2026-12-04T06:58:00.000Z", startedAt: "2026-12-04T06:58:02.000Z" });
    expect(getRunScheduleNote(late, "short", t, "en-US")).toBe(
      'workspace.workflows.run_started_late {"time":"07:00"}'
    );
    expect(getRunScheduleNote(late, "long", t, "en-US")).toBe(
      'workspace.workflows.run_started_late_detail {"duration":"58 minutes","time":"07:00"}'
    );
  });

  test("a run that only waited in the queue is not late: the tick found it on time", () => {
    const waited = summary({ createdAt: "2026-12-04T06:00:30.000Z", startedAt: "2026-12-04T06:40:00.000Z" });
    expect(getRunScheduleNote(waited, "short", t, "en-US")).toBeNull();
  });

  test("a Test run is never late, however long after its scheduled time it ran", () => {
    const testRun = summary({ isDryRun: true, createdAt: "2026-12-04T09:00:00.000Z" });
    expect(getRunScheduleNote(testRun, "short", t, "en-US")).toBeNull();
  });

  test("a run hours late says so in hours, counted from its creation when it never started", () => {
    const late = summary({ createdAt: "2026-12-04T09:00:00.000Z", startedAt: null });
    expect(getRunScheduleNote(late, "long", t, "en-US")).toBe(
      'workspace.workflows.run_started_late_detail {"duration":"3 hours","time":"07:00"}'
    );
  });

  test("a skipped firing whose unfinished run had no scheduled time says so without a time", () => {
    const skipped = summary({
      status: "skipped",
      skip: {
        reason: "previous_run_unfinished",
        count: 1,
        firstScheduledAt: "2026-12-04T13:20:00+01:00",
        lastScheduledAt: "2026-12-04T13:20:00+01:00",
      },
    });
    expect(getRunScheduleNote(skipped, "long", t, "en-US")).toBe(
      "workspace.workflows.run_skipped_previous_unfinished_detail_unknown"
    );
  });

  test("dropped firings after a skipped one name no earlier run", () => {
    const skipped = summary({
      status: "skipped",
      skip: {
        reason: "not_running",
        count: 2,
        firstScheduledAt: "2026-12-04T07:10:00+01:00",
        lastScheduledAt: "2026-12-04T07:20:00+01:00",
      },
    });
    expect(getRunScheduleNote(skipped, "long", t, "en-US")).toBe(
      'workspace.workflows.run_skipped_not_running_detail {"count":2,"first":"Dec 4, 7:10 AM","last":"Dec 4, 7:20 AM"}'
    );
  });
});

describe("getScheduleWithTime", () => {
  const schedule = { type: "days_of_week", days: ["mon"], time: "09:00" } satisfies TWorkflowSchedule;

  test("keeps the last time when a typed entry is empty, incomplete or outside the 24-hour clock", () => {
    expect(getScheduleWithTime(schedule, "17:30")).toEqual({ ...schedule, time: "17:30" });
    for (const time of ["", "17:", "09:00 AM", "24:00", "17:60"]) {
      expect(getScheduleWithTime(schedule, time), time).toBeNull();
    }
  });
});
