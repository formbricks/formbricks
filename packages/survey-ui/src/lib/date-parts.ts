/**
 * Pure helpers behind the Date question's "Dropdowns" display type: which part comes first, which
 * years, months and days can still be picked under the question's date bounds, and how the three
 * picked parts become the stored `YYYY-MM-DD` answer. The calendar is always Gregorian.
 */

export type TDateFormat = "M-d-y" | "d-M-y" | "y-M-d";
export type TDatePart = "day" | "month" | "year";

/** A partially or fully picked date. `month` is 1-based. */
export interface TDateParts {
  year?: number;
  month?: number;
  day?: number;
}

const PART_ORDER: Record<TDateFormat, TDatePart[]> = {
  "M-d-y": ["month", "day", "year"],
  "d-M-y": ["day", "month", "year"],
  "y-M-d": ["year", "month", "day"],
};

export const getDatePartOrder = (format: TDateFormat): TDatePart[] => PART_ORDER[format];

const pad = (value: number, length: number): string => String(value).padStart(length, "0");

/** The stored answer, or "" while any part is still unpicked: a partial date is no answer. */
export const composeIsoDate = ({ year, month, day }: TDateParts): string => {
  if (year === undefined || month === undefined || day === undefined) return "";
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
};

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export const parseIsoDateParts = (value: string | undefined): TDateParts => {
  const match = value ? ISO_DATE_PATTERN.exec(value) : null;
  if (!match) return {};
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
};

/** The question's date bounds as ISO `YYYY-MM-DD` strings, both inclusive. */
export interface TDateBounds {
  minDate: string;
  maxDate: string;
}

export interface TDatePartOptions {
  /** Newest first. */
  years: number[];
  months: number[];
  days: number[];
}

const MONTHS = Array.from({ length: 12 }, (_, index) => index + 1);
const DAYS = Array.from({ length: 31 }, (_, index) => index + 1);

const daysInMonth = (year: number, month: number): number => new Date(year, month, 0).getDate();

/** Comparable number for a date: 2008-06-15 → 20080615. */
const toKey = (year: number, month: number, day: number): number => year * 10_000 + month * 100 + day;

const parseBound = (value: string): { year: number; month: number; day: number; key: number } => {
  const { year = 0, month = 1, day = 1 } = parseIsoDateParts(value);
  return { year, month, day, key: toKey(year, month, day) };
};

/**
 * Years to try while the year is unpicked. Every year strictly inside the bounds allows every date,
 * so the two boundary years plus eight inner ones (eight consecutive years always hold a leap year,
 * even across a non-leap century like 2100) answer "does some year allow this?" exactly.
 */
const getCandidateYears = (minYear: number, maxYear: number): number[] => {
  const years = new Set([minYear, maxYear]);
  for (let year = minYear + 1; year < maxYear && year <= minYear + 8; year++) years.add(year);
  return [...years];
};

/**
 * What each dropdown may offer for the parts picked so far: years fit the picked month and day,
 * months the picked year, days the picked year and month; an unpicked part counts as "any". A month
 * change can still leave the picked day impossible: `keepPickableParts` then clears the day.
 */
export const getDatePartOptions = (selected: TDateParts, bounds: TDateBounds): TDatePartOptions => {
  const min = parseBound(bounds.minDate);
  const max = parseBound(bounds.maxDate);

  const isDateInBounds = (year: number, month: number, day: number): boolean => {
    if (day > daysInMonth(year, month)) return false;
    const key = toKey(year, month, day);
    return key >= min.key && key <= max.key;
  };

  const yearFitsPickedMonthAndDay = (year: number): boolean => {
    if (selected.month === undefined && selected.day === undefined) return true;
    const months = selected.month === undefined ? MONTHS : [selected.month];
    const days = selected.day === undefined ? DAYS : [selected.day];
    return months.some((month) => days.some((day) => isDateInBounds(year, month, day)));
  };

  // Years come last in the M-d-y and d-M-y orders, so they respect a month and day picked first.
  const years: number[] = [];
  for (let year = max.year; year >= min.year; year--) {
    if (yearFitsPickedMonthAndDay(year)) years.push(year);
  }

  const candidateYears =
    selected.year === undefined ? getCandidateYears(min.year, max.year) : [selected.year];

  const monthHasPickableDay = (year: number, month: number): boolean =>
    toKey(year, month, daysInMonth(year, month)) >= min.key && toKey(year, month, 1) <= max.key;

  const months = MONTHS.filter((month) => candidateYears.some((year) => monthHasPickableDay(year, month)));

  const candidateMonths = selected.month === undefined ? MONTHS : [selected.month];
  const days = DAYS.filter((day) =>
    candidateYears.some((year) => candidateMonths.some((month) => isDateInBounds(year, month, day)))
  );

  return { years, months, days };
};

/**
 * Drops each picked part the earlier parts or the bounds no longer allow, so a month or year change
 * that removes the picked day clears the day instead of keeping an impossible date.
 */
export const keepPickableParts = (parts: TDateParts, bounds: TDateBounds): TDateParts => {
  const kept: TDateParts = {};

  if (parts.year !== undefined && getDatePartOptions({}, bounds).years.includes(parts.year)) {
    kept.year = parts.year;
  }
  if (parts.month !== undefined && getDatePartOptions(kept, bounds).months.includes(parts.month)) {
    kept.month = parts.month;
  }
  if (parts.day !== undefined && getDatePartOptions(kept, bounds).days.includes(parts.day)) {
    kept.day = parts.day;
  }

  return kept;
};

const FALLBACK_LOCALE = "en-US";

/** `locale` pinned to the Gregorian calendar, or the fallback when the code is not a valid locale. */
const toGregorianLocale = (locale: string | undefined): string => {
  try {
    return new Intl.Locale(locale ?? FALLBACK_LOCALE, { calendar: "gregory" }).toString();
  } catch {
    return new Intl.Locale(FALLBACK_LOCALE, { calendar: "gregory" }).toString();
  }
};

/** January → December in the survey language, from the Gregorian calendar whatever the locale's default. */
export const getMonthNames = (locale: string | undefined): string[] => {
  const formatter = new Intl.DateTimeFormat(toGregorianLocale(locale), { month: "long", timeZone: "UTC" });
  return MONTHS.map((month) => formatter.format(Date.UTC(2000, month - 1, 1)));
};

/** A day or year written with the survey language's digits, without grouping ("2008", not "2,008"). */
export const formatDatePartNumber = (value: number, locale: string | undefined): string =>
  new Intl.NumberFormat(toGregorianLocale(locale), { useGrouping: false }).format(value);
