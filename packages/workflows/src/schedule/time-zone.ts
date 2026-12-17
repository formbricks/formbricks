/**
 * Wall clocks in an IANA time zone, read with the `Intl` API (ADR 0085: no cron or time zone library).
 * The one engine for workflow times: the Schedule trigger's firings and a Create invite expiry picked in
 * the editor both use it, so a time that comes twice resolves to its first occurrence in both. Kept in
 * this package because it has no dependencies and the app can import it, not the other way round.
 */

export interface TWallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** The longest time zone name taken. The longest IANA name, America/Argentina/ComodRivadavia, has 32. */
export const WORKFLOW_TIME_ZONE_MAX_LENGTH = 64;

/**
 * How many formatters the process keeps. About 600 zone names exist, but `Intl` takes any letter case of
 * one, so a caller could make the names without end; past this the cache starts over.
 */
const MAX_CACHED_FORMATTERS = 1000;

const formatters = new Map<string, Intl.DateTimeFormat>();

/**
 * One formatter per zone for the process. A name the runtime refuses is not kept: any string reaches here
 * from a request, and a cache of refusals would grow with every new one.
 */
const lookupFormatter = (timeZone: string): Intl.DateTimeFormat | null => {
  if (timeZone.length > WORKFLOW_TIME_ZONE_MAX_LENGTH) return null;
  const cached = formatters.get(timeZone);
  if (cached) return cached;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
  } catch {
    return null;
  }
  if (formatters.size >= MAX_CACHED_FORMATTERS) formatters.clear();
  formatters.set(timeZone, formatter);
  return formatter;
};

/**
 * Whether the runtime knows `timeZone` as a named zone. An offset such as `+01:00`, which newer
 * runtimes also accept, is refused: a schedule follows a zone's clock, daylight saving included.
 */
export const isKnownWorkflowTimeZone = (timeZone: string): boolean =>
  /^[A-Za-z]/.test(timeZone) && lookupFormatter(timeZone) !== null;

const getFormatter = (timeZone: string): Intl.DateTimeFormat => {
  const formatter = lookupFormatter(timeZone);
  if (!formatter) throw new RangeError(`Unknown time zone: ${timeZone}`);
  return formatter;
};

/** What a clock on the wall in `timeZone` shows at `instant`, to the second. */
export const getWallClock = (instant: Date, timeZone: string): TWallClock => {
  const parts = getFormatter(timeZone).formatToParts(instant);
  const read = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour"),
    minute: read("minute"),
    second: read("second"),
  };
};

const wallAsUtc = (wall: TWallClock): number =>
  Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);

/** How far `timeZone`'s wall clock runs ahead of UTC at `instant`, in milliseconds (to the second). */
export const getUtcOffsetMs = (instant: Date, timeZone: string): number =>
  wallAsUtc(getWallClock(instant, timeZone)) - Math.floor(instant.getTime() / 1000) * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

const showsWall = (instant: number, wall: TWallClock, timeZone: string): boolean =>
  wallAsUtc(getWallClock(new Date(instant), timeZone)) === wallAsUtc(wall);

/**
 * The instant a wall clock in `timeZone` shows `wall`. A time that comes twice resolves to the first;
 * a time the clock skips resolves to the same wall time read with the offset before the jump, so it
 * comes later by the length of the gap (02:30 becomes 03:30). Offsets are read a day before and after,
 * since no zone changes its clock twice within two days.
 */
export const getInstantOfWallClock = (wall: TWallClock, timeZone: string): Date => {
  const local = wallAsUtc(wall);
  const offsetBefore = getUtcOffsetMs(new Date(local - DAY_MS), timeZone);
  const offsetAfter = getUtcOffsetMs(new Date(local + DAY_MS), timeZone);
  const candidates = [local - offsetBefore, local - offsetAfter]
    .filter((instant) => showsWall(instant, wall, timeZone))
    .sort((a, b) => a - b);
  return new Date(candidates[0] ?? local - offsetBefore);
};

const pad = (value: number, length = 2): string => String(Math.abs(value)).padStart(length, "0");

/** A clock or calendar number in two digits: `9` → `09`, the way schedule times are written. */
export const padClockNumber = (value: number): string => pad(value);

/** `2026-12-07` for the calendar day of a wall clock. */
export const formatWallDate = (wall: Pick<TWallClock, "year" | "month" | "day">): string =>
  `${pad(wall.year, 4)}-${pad(wall.month)}-${pad(wall.day)}`;

/** `2026-12-07T09:00:00+01:00`: `instant` on the wall clock of `timeZone`, with that zone's offset. */
export const formatInstantWithOffset = (instant: Date, timeZone: string): string => {
  const wall = getWallClock(instant, timeZone);
  const offsetMinutes = Math.round(getUtcOffsetMs(instant, timeZone) / 60_000);
  const sign = offsetMinutes < 0 ? "-" : "+";
  const offset = `${sign}${pad(Math.trunc(offsetMinutes / 60))}:${pad(offsetMinutes % 60)}`;
  return `${formatWallDate(wall)}T${pad(wall.hour)}:${pad(wall.minute)}:${pad(wall.second)}${offset}`;
};
