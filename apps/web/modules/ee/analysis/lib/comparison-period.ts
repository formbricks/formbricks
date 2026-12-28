import {
  addDays,
  differenceInCalendarDays,
  endOfMonth,
  endOfQuarter,
  startOfQuarter,
  subHours,
  subMonths,
  subQuarters,
  subYears,
} from "date-fns";
import type { TChartConfig, TChartQuery } from "@formbricks/types/analysis";
import { type TDateRangePreset, isSubDayDateRangePreset, resolveDateRangePreset } from "@/lib/date-ranges";
import { formatLocalDay, parseLocalDay } from "@/lib/utils/datetime";
import {
  COLLECTED_AT_DIMENSION,
  type TDateClock,
  isRealIsoDate,
} from "@/modules/ee/analysis/dashboards/lib/dashboard-date-filter";

/** What a Big number is compared with (ENG-8562). Absent from a chart's config means no comparison. */
export type TCompareWith = NonNullable<TChartConfig["compareWith"]>;

/** Both ends included: calendar days (`yyyy-MM-dd`), or instants for a range with a time of day. */
export type TPeriod = { from: string; to: string };

type TShift = (range: [Date, Date]) => [Date, Date];

const oneYearEarlier: TShift = ([from, to]) => [subYears(from, 1), subYears(to, 1)];

/** All of the month `months` before the one that starts at `from`. */
const wholeMonthEarlier =
  (months: number): TShift =>
  ([from]) => {
    const earlier = subMonths(from, months);
    return [earlier, endOfMonth(earlier)];
  };

/** The same number of calendar days, ending the day before the range starts. */
const sameLengthBefore: TShift = ([from, to]) => {
  const days = differenceInCalendarDays(to, from) + 1;
  return [addDays(from, -days), addDays(from, -1)];
};

/**
 * Calendar ranges are compared by the calendar, not by an equal number of days: 1–25 December with
 * 1–25 November, and all of November with all of October. A day the earlier month lacks becomes its
 * last one (1–31 March with 1–28 February). Every other range moves back by its own length.
 */
const CALENDAR_SHIFTS: Partial<Record<TDateRangePreset, TShift>> = {
  "this month": ([from, to]) => [subMonths(from, 1), subMonths(to, 1)],
  "last month": wholeMonthEarlier(1),
  "this quarter": ([from, to]) => [subQuarters(from, 1), subQuarters(to, 1)],
  "last quarter": ([from]) => {
    const earlier = subQuarters(from, 1);
    return [startOfQuarter(earlier), endOfQuarter(earlier)];
  },
  "this year": oneYearEarlier,
  "last year": oneYearEarlier,
};

const toDays = ([from, to]: [Date, Date]): TPeriod => ({
  from: formatLocalDay(from),
  to: formatLocalDay(to),
});
const toInstants = ([from, to]: [Date, Date]): TPeriod => ({
  from: from.toISOString(),
  to: to.toISOString(),
});

/** The days a date range covers in the reporting zone, or null for a relative one only Cube can read. */
export const resolvePeriod = (
  dateRange: string | [string, string],
  { timeZone, now = new Date() }: TDateClock
): TPeriod | null => {
  if (Array.isArray(dateRange)) {
    return dateRange.every(isRealIsoDate) ? { from: dateRange[0], to: dateRange[1] } : null;
  }
  const range = resolveDateRangePreset(dateRange, timeZone, now);
  if (!range) return null;
  return isSubDayDateRangePreset(dateRange) ? toInstants(range) : toDays(range);
};

/**
 * The days a date range covers in the reporting zone, and the earlier days it is compared with. Null for
 * a relative range only Cube can read (one older charts were saved with), which has no dates to move.
 */
export const resolveComparisonPeriods = (
  dateRange: string | [string, string],
  compareWith: TCompareWith,
  { timeZone, now = new Date() }: TDateClock
): { current: TPeriod; earlier: TPeriod } | null => {
  if (Array.isArray(dateRange)) {
    if (!dateRange.every(isRealIsoDate)) return null;
    const range: [Date, Date] = [parseLocalDay(dateRange[0]), parseLocalDay(dateRange[1])];
    const shift = compareWith === "samePeriodLastYear" ? oneYearEarlier : sameLengthBefore;
    return { current: toDays(range), earlier: toDays(shift(range)) };
  }

  const range = resolveDateRangePreset(dateRange, timeZone, now);
  if (!range) return null;
  if (isSubDayDateRangePreset(dateRange)) {
    const earlier: [Date, Date] =
      compareWith === "samePeriodLastYear"
        ? oneYearEarlier(range)
        : [subHours(range[0], 24), new Date(range[0].getTime() - 1)];
    return { current: toInstants(range), earlier: toInstants(earlier) };
  }
  const preset = dateRange.toLowerCase().trim() as TDateRangePreset;
  // All of February 2029 is compared with all of February 2028, its 29th included.
  const yearShift = preset === "last month" ? wholeMonthEarlier(12) : oneYearEarlier;
  const shift =
    compareWith === "samePeriodLastYear" ? yearShift : (CALENDAR_SHIFTS[preset] ?? sameLengthBefore);
  return { current: toDays(range), earlier: toDays(shift(range)) };
};

/**
 * The query over the earlier period: the same measures and filters, with only the "Collected at" range
 * moved. Null when the query has no such range ("All time"), or one that cannot be moved.
 */
export const toEarlierPeriodQuery = (
  query: TChartQuery,
  compareWith: TCompareWith,
  clock: TDateClock
): { query: TChartQuery; current: TPeriod; earlier: TPeriod } | null => {
  const timeDimensions = query.timeDimensions ?? [];
  const index = timeDimensions.findIndex((td) => td.dimension === COLLECTED_AT_DIMENSION && td.dateRange);
  const dateRange = index === -1 ? undefined : timeDimensions[index].dateRange;
  const periods = dateRange && resolveComparisonPeriods(dateRange, compareWith, clock);
  if (!periods) return null;
  const { from, to } = periods.earlier;
  return {
    ...periods,
    query: {
      ...query,
      timeDimensions: timeDimensions.map((td, position) =>
        position === index ? { ...td, dateRange: [from, to] } : td
      ),
    },
  };
};

/** Whether a chart has a date range on Collected at that can be moved back, so it can be compared. */
export const canCompare = (query: TChartQuery | null | undefined): boolean =>
  Boolean(query && toEarlierPeriodQuery(query, "previousPeriod", { timeZone: "UTC" }));
