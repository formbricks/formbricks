import { describe, expect, test } from "vitest";
import {
  SURVEY_SCHEDULING_LOCAL_HOUR,
  SURVEY_SCHEDULING_LOCAL_MINUTE,
  SURVEY_SCHEDULING_TIME_ZONE,
} from "./constants";
import { createSurveySchedulingDateUtils } from "./date-utils";

// Older editors encoded a picked day as noon UTC. Keep exercising that payload on re-selection.
const toDateOnlySelection = (date: Date): Date =>
  new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), 12));

const defaultConfig = {
  timeZone: "Europe/Berlin",
  localHour: 0,
  localMinute: 0,
};

const {
  toCalendarDate,
  getMinimumSurveySchedulingCalendarDate,
  normalizeDateOnlySelectionToSurveySchedulingDateTime,
} = createSurveySchedulingDateUtils(defaultConfig);

describe("survey scheduling date utils", () => {
  test.each([
    ["Pacific/Auckland", "2026-12-17", "2026-12-16T20:00:00Z"],
    ["Pacific/Auckland", "2026-09-26", "2026-09-25T21:00:00Z"],
    ["Pacific/Auckland", "2026-09-27", "2026-09-26T20:00:00Z"],
    ["Pacific/Kiritimati", "2026-12-17", "2026-12-16T19:00:00Z"],
    ["Pacific/Midway", "2026-12-17", "2026-12-17T20:00:00Z"],
    ["Etc/GMT+12", "2026-12-17", "2026-12-17T21:00:00Z"],
    ["Europe/Berlin", "2026-12-17", "2026-12-17T08:00:00Z"],
    ["UTC", "2026-12-17", "2026-12-17T09:00:00Z"],
    ["America/New_York", "2026-12-17", "2026-12-17T14:00:00Z"],
    ["Asia/Kolkata", "2026-12-17", "2026-12-17T03:30:00Z"],
    ["Asia/Tokyo", "2026-12-17", "2026-12-17T00:00:00Z"],
  ])("schedules the picked day at 09:00 in %s on %s across saves", (timeZone, day, expected) => {
    const {
      fromCalendarDate,
      toCalendarDate: toPickerDate,
      normalizeDateOnlySelectionToSurveySchedulingDateTime: normalize,
    } = createSurveySchedulingDateUtils({ timeZone, localHour: 9, localMinute: 0 });
    const selection = fromCalendarDate(new Date(`${day}T00:00:00`));
    const saved = normalize(selection);

    expect(saved).toEqual(new Date(expected));
    expect(selection).toEqual(saved);
    expect(toPickerDate(selection)).toEqual(new Date(`${day}T12:00:00`));
    expect(fromCalendarDate(toPickerDate(selection))).toEqual(saved);
    expect(normalize(normalize(saved))).toEqual(saved);
  });

  test("keeps a noon UTC instant on its scheduling day in Auckland", () => {
    const utils = createSurveySchedulingDateUtils({ ...defaultConfig, timeZone: "Pacific/Auckland" });
    const stored = new Date("2026-12-17T12:00:00Z");

    expect(utils.normalizeDateOnlySelectionToSurveySchedulingDateTime(stored)).toEqual(
      new Date("2026-12-18T00:00:00+13:00")
    );
  });

  test("round-trips stored date-only values back to the selected calendar day", () => {
    const storedDate = new Date("2026-04-17T12:00:00.000Z");
    const calendarDate = toCalendarDate(storedDate);

    expect(calendarDate.getFullYear()).toBe(2026);
    expect(calendarDate.getMonth()).toBe(3);
    expect(calendarDate.getDate()).toBe(17);
    expect(calendarDate.getHours()).toBe(12);
  });

  test("normalizes selected dates to the configured survey scheduling time", () => {
    const storedDate = new Date("2026-01-17T12:00:00.000Z");

    expect(normalizeDateOnlySelectionToSurveySchedulingDateTime(storedDate)?.toISOString()).toBe(
      "2026-01-16T23:00:00.000Z"
    );
  });

  test.each([
    ["Africa/Cairo", "2027-04-30", 0, 0, "2027-04-30T01:00:00+03:00"],
    ["Asia/Beirut", "2027-03-28", 0, 0, "2027-03-28T01:00:00+03:00"],
    ["Australia/Lord_Howe", "2027-10-03", 2, 15, "2027-10-03T02:45:00+11:00"],
    ["America/New_York", "2027-03-14", 2, 30, "2027-03-14T03:30:00-04:00"],
    ["America/Nuuk", "2027-03-27", 23, 30, "2027-03-28T00:30:00-01:00"],
  ])(
    "moves a skipped time forward by the clock change and stays stable on re-save in %s",
    (timeZone, day, localHour, localMinute, expected) => {
      const { normalizeDateOnlySelectionToSurveySchedulingDateTime: normalize } =
        createSurveySchedulingDateUtils({ timeZone, localHour, localMinute });

      const scheduled = normalize(new Date(`${day}T12:00:00Z`));

      expect(scheduled).toEqual(new Date(expected));
      expect(normalize(scheduled)).toEqual(scheduled);
    }
  );

  test("keeps consecutive dates distinct when a skipped evening time moves past midnight", () => {
    const utils = createSurveySchedulingDateUtils({
      timeZone: "America/Nuuk",
      localHour: 23,
      localMinute: 30,
    });
    const opening = new Date("2027-03-28T00:30:00-01:00");
    const closing = new Date("2027-03-28T23:30:00-01:00");

    const selected = toDateOnlySelection(utils.toCalendarDate(opening));
    expect(selected).toEqual(new Date("2027-03-27T12:00:00Z"));
    expect(utils.normalizeDateOnlySelectionToSurveySchedulingDateTime(selected)).toEqual(opening);
    expect(toDateOnlySelection(utils.toCalendarDate(closing))).toEqual(new Date("2027-03-28T12:00:00Z"));
  });

  test.each([
    ["Europe/Berlin", "2027-10-31", 2, "2027-10-31T02:30:00+01:00"],
    ["America/New_York", "2027-11-07", 1, "2027-11-07T01:30:00-04:00"],
  ])("keeps the same occurrence of a repeated time in %s", (timeZone, day, localHour, expected) => {
    const { normalizeDateOnlySelectionToSurveySchedulingDateTime: normalize } =
      createSurveySchedulingDateUtils({ timeZone, localHour, localMinute: 30 });

    expect(normalize(new Date(`${day}T12:00:00Z`))).toEqual(new Date(expected));
  });

  test("keeps already-normalized survey scheduling values stable when re-saved", () => {
    const normalizedStoredDate = new Date("2026-04-16T22:00:00.000Z");
    const calendarDate = toCalendarDate(normalizedStoredDate);
    const reselectedDate = toDateOnlySelection(calendarDate);

    expect(reselectedDate.toISOString()).toBe("2026-04-17T12:00:00.000Z");
    expect(normalizeDateOnlySelectionToSurveySchedulingDateTime(normalizedStoredDate)?.toISOString()).toBe(
      "2026-04-16T22:00:00.000Z"
    );
    expect(normalizeDateOnlySelectionToSurveySchedulingDateTime(reselectedDate)?.toISOString()).toBe(
      "2026-04-16T22:00:00.000Z"
    );
  });

  test("uses the timezone's DST offset when normalizing summer dates", () => {
    const storedDate = new Date("2026-07-10T12:00:00.000Z");

    expect(normalizeDateOnlySelectionToSurveySchedulingDateTime(storedDate)?.toISOString()).toBe(
      "2026-07-09T22:00:00.000Z"
    );
  });

  test("uses the next schedulable calendar day after today's run time passes", () => {
    const minSelectableDate = getMinimumSurveySchedulingCalendarDate(new Date("2026-04-16T21:30:00.000Z"));

    expect(minSelectableDate.getFullYear()).toBe(2026);
    expect(minSelectableDate.getMonth()).toBe(3);
    expect(minSelectableDate.getDate()).toBe(17);
    expect(minSelectableDate.getHours()).toBe(12);
  });

  test("honors a runtime-configured timezone, hour, and minute", () => {
    const { normalizeDateOnlySelectionToSurveySchedulingDateTime: normalize } =
      createSurveySchedulingDateUtils({
        timeZone: "America/New_York",
        localHour: 18,
        localMinute: 45,
      });
    const storedDate = new Date("2026-01-17T12:00:00.000Z");

    // 2026-01-17 18:45 in America/New_York (EST, UTC-5) is 23:45 UTC.
    expect(normalize(storedDate)?.toISOString()).toBe("2026-01-17T23:45:00.000Z");
  });

  test("documents the default scheduling configuration", () => {
    expect(SURVEY_SCHEDULING_TIME_ZONE).toBe("Europe/Berlin");
    expect(SURVEY_SCHEDULING_LOCAL_HOUR).toBe(0);
    expect(SURVEY_SCHEDULING_LOCAL_MINUTE).toBe(0);
  });
});
