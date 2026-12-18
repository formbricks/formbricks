import { describe, expect, test } from "vitest";
import type { TScheduleTriggerConfig } from "../types/triggers/schedule";
import { getNextScheduledTime, summarizeMissedFirings, toScheduleVariables } from "./next-run";

const at = (iso: string): Date => new Date(iso);
const next = (config: TScheduleTriggerConfig, after: string): string =>
  getNextScheduledTime(config, at(after)).toISOString();

/** Every scheduled time in [from, to), walking the schedule from just before `from`. */
const firingsBetween = (config: TScheduleTriggerConfig, from: string, to: string): string[] => {
  const out: string[] = [];
  let cursor = new Date(at(from).getTime() - 1);
  for (;;) {
    cursor = getNextScheduledTime(config, cursor);
    if (cursor >= at(to)) return out;
    out.push(cursor.toISOString());
  }
};

const berlin = (schedule: TScheduleTriggerConfig["schedule"]): TScheduleTriggerConfig => ({
  timeZone: "Europe/Berlin",
  schedule,
});

describe("every N minutes", () => {
  test("runs on the clock, strictly after the given time", () => {
    const config = berlin({ type: "every_n_minutes", minutes: 15 });
    expect(next(config, "2026-12-07T08:07:30.000Z")).toBe("2026-12-07T08:15:00.000Z");
    expect(next(config, "2026-12-07T08:15:00.000Z")).toBe("2026-12-07T08:30:00.000Z");
    expect(next(config, "2026-12-07T08:59:59.999Z")).toBe("2026-12-07T09:00:00.000Z");
  });

  test("keeps going in real time over the night the clocks go forward", () => {
    const config = berlin({ type: "every_n_minutes", minutes: 30 });
    // 28 March 2027: 02:00 CET jumps to 03:00 CEST, at 01:00 UTC.
    expect(firingsBetween(config, "2027-03-28T00:00:00.000Z", "2027-03-28T02:00:00.000Z")).toEqual([
      "2027-03-28T00:00:00.000Z",
      "2027-03-28T00:30:00.000Z",
      "2027-03-28T01:00:00.000Z",
      "2027-03-28T01:30:00.000Z",
    ]);
  });

  test("uses the minutes of the local clock in a zone offset by 30 minutes", () => {
    // Kolkata is UTC+05:30, so local :00, :20 and :40 are :30, :50 and :10 in UTC.
    const config: TScheduleTriggerConfig = {
      timeZone: "Asia/Kolkata",
      schedule: { type: "every_n_minutes", minutes: 20 },
    };
    expect(next(config, "2026-12-07T08:31:00.000Z")).toBe("2026-12-07T08:50:00.000Z");
    expect(next(config, "2026-12-07T08:50:00.000Z")).toBe("2026-12-07T09:10:00.000Z");
  });
});

describe("every hour", () => {
  const hourlyAt30 = berlin({ type: "every_hour", minute: 30 });

  test("runs at the chosen minute of every hour", () => {
    expect(next(hourlyAt30, "2026-12-07T08:29:00.000Z")).toBe("2026-12-07T08:30:00.000Z");
    expect(next(hourlyAt30, "2026-12-07T08:30:00.000Z")).toBe("2026-12-07T09:30:00.000Z");
  });

  test("runs 23 times on the day the clocks go forward and 25 times on the day they go back", () => {
    // Local days in Berlin: 28 March 2027 is 23 hours long, 31 October 2027 is 25.
    expect(firingsBetween(hourlyAt30, "2027-03-27T23:00:00.000Z", "2027-03-28T22:00:00.000Z")).toHaveLength(
      23
    );
    expect(firingsBetween(hourlyAt30, "2027-10-30T22:00:00.000Z", "2027-10-31T23:00:00.000Z")).toHaveLength(
      25
    );
  });

  test("uses the minutes of the local clock in a zone offset by 45 minutes", () => {
    // Kathmandu is UTC+05:45: local :00 is :15 in UTC.
    const config: TScheduleTriggerConfig = {
      timeZone: "Asia/Kathmandu",
      schedule: { type: "every_hour", minute: 0 },
    };
    expect(next(config, "2026-12-07T08:20:00.000Z")).toBe("2026-12-07T09:15:00.000Z");
  });
});

describe("days of the week at a time", () => {
  test("runs on the chosen days at the time in the trigger's zone", () => {
    const config = berlin({ type: "days_of_week", days: ["mon", "wed"], time: "08:00" });
    // Monday 7 December 2026, 08:00 CET is 07:00 UTC.
    expect(next(config, "2026-12-06T12:00:00.000Z")).toBe("2026-12-07T07:00:00.000Z");
    expect(next(config, "2026-12-07T07:00:00.000Z")).toBe("2026-12-09T07:00:00.000Z");
    expect(next(config, "2026-12-09T07:00:00.000Z")).toBe("2026-12-14T07:00:00.000Z");
  });

  test("keeps the local time across daylight saving", () => {
    const config = berlin({ type: "days_of_week", days: ["mon"], time: "08:00" });
    // Monday 29 March 2027 is summer time: 08:00 CEST is 06:00 UTC.
    expect(next(config, "2027-03-23T12:00:00.000Z")).toBe("2027-03-29T06:00:00.000Z");
  });

  test("a time the clock skips runs later by the length of the gap", () => {
    // Sunday 28 March 2027 has no 02:30 in Berlin; it runs at 03:30 CEST, 01:30 UTC.
    const config = berlin({ type: "days_of_week", days: ["sun"], time: "02:30" });
    expect(next(config, "2027-03-27T12:00:00.000Z")).toBe("2027-03-28T01:30:00.000Z");
  });

  test("a time that comes twice runs at the first one only", () => {
    // Sunday 31 October 2027 has 02:30 twice in Berlin: 00:30 UTC (CEST) and 01:30 UTC (CET).
    const config = berlin({ type: "days_of_week", days: ["sun"], time: "02:30" });
    expect(next(config, "2027-10-30T12:00:00.000Z")).toBe("2027-10-31T00:30:00.000Z");
    // Computed between the two, the second one is not offered: the next is a week later.
    expect(next(config, "2027-10-31T01:00:00.000Z")).toBe("2027-11-07T01:30:00.000Z");
  });

  test("all seven days runs daily, also in a zone offset by 30 minutes", () => {
    const config: TScheduleTriggerConfig = {
      timeZone: "Asia/Kolkata",
      schedule: {
        type: "days_of_week",
        days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
        time: "09:00",
      },
    };
    // 09:00 IST is 03:30 UTC.
    expect(next(config, "2026-12-07T03:30:00.000Z")).toBe("2026-12-08T03:30:00.000Z");
  });
});

describe("the Variables of a firing", () => {
  test("are its scheduled time with the zone's offset and that day's date", () => {
    expect(toScheduleVariables(at("2026-12-07T08:00:00.000Z"), "Europe/Berlin")).toEqual({
      scheduledAt: "2026-12-07T09:00:00+01:00",
      date: "2026-12-07",
    });
    expect(toScheduleVariables(at("2026-12-07T20:30:00.000Z"), "Asia/Kolkata")).toEqual({
      scheduledAt: "2026-12-08T02:00:00+05:30",
      date: "2026-12-08",
    });
    expect(toScheduleVariables(at("2026-12-07T08:00:00.000Z"), "UTC")).toEqual({
      scheduledAt: "2026-12-07T08:00:00+00:00",
      date: "2026-12-07",
    });
  });
});

describe("missed firings", () => {
  const every10 = berlin({ type: "every_n_minutes", minutes: 10 });

  test("counts the firings after the due one up to now, and names the next future one", () => {
    expect(
      summarizeMissedFirings(every10, at("2026-12-04T06:00:00.000Z"), at("2026-12-04T06:55:00.000Z"))
    ).toEqual({
      dropped: { count: 5, first: at("2026-12-04T06:10:00.000Z"), last: at("2026-12-04T06:50:00.000Z") },
      next: at("2026-12-04T07:00:00.000Z"),
    });
  });

  test("drops nothing for a firing that is due now", () => {
    expect(
      summarizeMissedFirings(every10, at("2026-12-04T06:00:00.000Z"), at("2026-12-04T06:00:40.000Z"))
    ).toEqual({ dropped: null, next: at("2026-12-04T06:10:00.000Z") });
  });
});

describe("a schedule type the schema doesn't know", () => {
  test("throws instead of returning no time", () => {
    const config = {
      timeZone: "UTC",
      schedule: { type: "every_full_moon" },
    } as unknown as TScheduleTriggerConfig;
    expect(() => getNextScheduledTime(config, at("2026-01-01T00:00:00Z"))).toThrow("Unhandled schedule type");
  });
});
