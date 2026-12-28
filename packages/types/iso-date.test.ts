import { describe, expect, test } from "vitest";
import { ZIsoDateOrDateTime } from "./embedded-data";
import { coerceToEmbeddedDataType } from "./embedded-data-resolver";
import { isIsoDateOrUtcDatetime } from "./iso-date";

const pad = (value: number, length = 2): string => String(value).padStart(length, "0");

/** The candidates the helper and the schema disagree on; naming them beats a bare count in a failure. */
const disagreements = (candidates: string[]): string[] =>
  candidates.filter(
    (candidate) => isIsoDateOrUtcDatetime(candidate) !== ZIsoDateOrDateTime.safeParse(candidate).success
  );

describe("isIsoDateOrUtcDatetime agrees with ZIsoDateOrDateTime", () => {
  test("on every month and day, impossible ones included, across leap and common years", () => {
    // 0000, 2000 and 2400 are leap; 1900 and 2100 are not, though divisible by 4.
    const years = [0, 1, 4, 100, 400, 1900, 1999, 2000, 2023, 2024, 2025, 2100, 2400, 9996, 9999];
    const dates = years.flatMap((year) =>
      Array.from({ length: 15 }, (_, month) =>
        Array.from({ length: 34 }, (__, day) => `${pad(year, 4)}-${pad(month)}-${pad(day)}`)
      ).flat()
    );

    expect(disagreements(dates)).toEqual([]);
    expect(disagreements(dates.map((date) => `${date}T10:30:00Z`))).toEqual([]);
  });

  test("on 29 February of every four-digit year", () => {
    const leapDays = Array.from({ length: 10_000 }, (_, year) => `${pad(year, 4)}-02-29`);
    expect(disagreements(leapDays)).toEqual([]);
  });

  test("on every hour, minute and second, out-of-range ones included", () => {
    const times = [
      ...Array.from({ length: 100 }, (_, hour) => `${pad(hour)}:30:00`),
      ...Array.from({ length: 100 }, (_, minute) => `10:${pad(minute)}:00`),
      ...Array.from({ length: 100 }, (_, second) => `10:30:${pad(second)}`),
    ];
    expect(disagreements(times.map((time) => `2026-08-06T${time}Z`))).toEqual([]);
  });

  test.each([
    // Accepted
    ["2026-08-06", true],
    ["2024-02-29", true],
    ["2026-08-06T10:30:00Z", true],
    ["2026-08-06T10:30:00.1Z", true],
    ["2026-08-06T10:30:00.123456789Z", true],
    // Offsets and zones
    ["2026-08-06T10:30:00+02:00", false],
    ["2026-08-06T10:30:00-00:00", false],
    ["2026-08-06T10:30:00+0200", false],
    ["2026-08-06T10:30:00", false],
    ["2026-08-06T10:30:00z", false],
    ["2026-08-06Z", false],
    // Precision
    ["2026-08-06T10Z", false],
    ["2026-08-06T10:30Z", false],
    ["2026-08-06T10:30", false],
    ["2026-08-06T10:30:00.Z", false],
    ["2026-08-06T10:30:00,123Z", false],
    ["2026-08-06T24:00:00Z", false],
    ["2026-08-06T23:59:60Z", false],
    // Days that don't exist
    ["2023-02-29", false],
    ["1900-02-29", false],
    ["2026-02-30T10:30:00Z", false],
    ["2026-04-31", false],
    // Shape
    ["", false],
    [" 2026-08-06", false],
    ["2026-08-06 ", false],
    ["2026-08-06\n", false],
    ["2026-08-06T10:30:00Z\n", false],
    ["2026-08-06\n2026-08-07", false],
    ["2026-08-06 10:30:00Z", false],
    ["2026-08-06t10:30:00Z", false],
    ["2026-8-6", false],
    ["26-08-06", false],
    ["+002026-08-06", false],
    ["-2026-08-06", false],
    ["20260806", false],
    ["2026-W32-4", false],
    ["2026-218", false],
    ["2026/08/06", false],
    ["06.08.2026", false],
    ["２０２６-08-06", false],
    ["banana", false],
  ])("on %j (%s)", (candidate, accepted) => {
    expect(ZIsoDateOrDateTime.safeParse(candidate).success).toBe(accepted);
    expect(isIsoDateOrUtcDatetime(candidate)).toBe(accepted);
    // The caller keeps an accepted string as it is.
    expect(coerceToEmbeddedDataType(candidate, "date")).toBe(accepted ? candidate : undefined);
  });
});
