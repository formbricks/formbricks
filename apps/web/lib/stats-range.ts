import { addDays as addCalendarDays, max, min } from "date-fns";
import {
  DATE_RANGE_PRESETS,
  type TDateRangePreset,
  getCalendarDayInTimeZone,
  isSubDayDateRangePreset,
  resolveDateRangePreset,
} from "@/lib/date-ranges";
import { formatDateForDisplay, formatLocalDay, parseLocalDay } from "@/lib/utils/datetime";

// A date range of whole UTC days, as the creative summary and a distribution's page pick and read them.
// Counts are cut in UTC days (the server's receive time), whatever zone the viewer or the organization is
// in: a day the page names is the day the server counted.

const STATS_TIME_ZONE = "UTC";
const DAY_MS = 86_400_000;

/** The range a request gets without `from` and `to`: the 30 UTC days up to today. */
export const DEFAULT_STATS_RANGE_DAYS = 30;
/** The longest range one request may ask for: a year, leap day included. */
export const MAX_STATS_RANGE_DAYS = 366;

/** Inclusive UTC days, as `yyyy-MM-dd`. */
export interface TStatsRange {
  from: string;
  to: string;
}

export type TStatsRangeResult =
  | { ok: true; range: TStatsRange }
  | { ok: false; invalidParam: { name: string; reason: string } };

export const toUtcDay = (at: Date): string => at.toISOString().slice(0, 10);

const addDays = (day: string, days: number): string => toUtcDay(new Date(Date.parse(day) + days * DAY_MS));

const daysBetween = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / DAY_MS;

/** `to` defaults to today (UTC) and `from` to 29 days before `to`; both are inclusive. */
export const resolveStatsRange = (query: { from?: string; to?: string }, now: Date): TStatsRangeResult => {
  const to = query.to ?? toUtcDay(now);
  const from = query.from ?? addDays(to, 1 - DEFAULT_STATS_RANGE_DAYS);

  if (from > to) {
    return { ok: false, invalidParam: { name: "from", reason: "`from` must not be after `to`" } };
  }
  if (daysBetween(from, to) + 1 > MAX_STATS_RANGE_DAYS) {
    return {
      ok: false,
      invalidParam: { name: "from", reason: `The range can span at most ${MAX_STATS_RANGE_DAYS} days` },
    };
  }
  return { ok: true, range: { from, to } };
};

/** Every UTC day of the range, in order. */
export const listStatsDays = ({ from, to }: TStatsRange): string[] => {
  const days: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
};

/** The shared date presets that span whole days; counts have no time of day, so "last 24 hours" can't apply. */
export type TStatsRangePreset = Exclude<TDateRangePreset, "last 24 hours">;

export const STATS_RANGE_PRESETS = DATE_RANGE_PRESETS.filter(
  (preset): preset is TStatsRangePreset => !isSubDayDateRangePreset(preset)
);

/** A preset, or calendar days picked by hand (date-only values, as the calendar emits them). */
export type TStatsRangeSelection = { preset: TStatsRangePreset } | { preset: null; from: Date; to: Date };

/** Today's UTC day as a date-only value: the last day anything can have been counted on. */
export const getStatsToday = (now: Date): Date => getCalendarDayInTimeZone(now, STATS_TIME_ZONE);

/**
 * The UTC days the selection covers, as the API spells them. A hand-picked range ends today at the
 * latest and keeps its latest `MAX_STATS_RANGE_DAYS` days, so it is always one the API accepts.
 */
export const resolveStatsRangeSelection = (selection: TStatsRangeSelection, now: Date): TStatsRange => {
  const today = getStatsToday(now);
  const [start, end] =
    selection.preset === null
      ? [selection.from, selection.to]
      : (resolveDateRangePreset(selection.preset, STATS_TIME_ZONE, now) ?? [today, today]);
  const to = min([end, today]);
  const from = min([max([start, addCalendarDays(to, 1 - MAX_STATS_RANGE_DAYS)]), to]);
  return { from: formatLocalDay(from), to: formatLocalDay(to) };
};

const DAY_LABEL_OPTIONS: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };

/**
 * A `yyyy-MM-dd` day as the page shows it ("Oct 15"). Parsed to local midnight, so it reads as that day
 * in any zone; `new Date(day)` would be UTC midnight and show the day before west of UTC.
 */
export const formatStatsDay = (day: string, locale: string): string =>
  formatDateForDisplay(parseLocalDay(day), locale, DAY_LABEL_OPTIONS);

/** The UTC days a range covers, shown next to the preset's name so the window behind the numbers is visible. */
export const formatStatsRange = ({ from, to }: TStatsRange, locale: string): string =>
  from === to
    ? formatStatsDay(from, locale)
    : `${formatStatsDay(from, locale)} – ${formatStatsDay(to, locale)}`;
