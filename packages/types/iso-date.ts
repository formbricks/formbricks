/**
 * The ISO 8601 rule for a stored `date` value, without zod so the survey renderer can use it (ENG-7995).
 * `iso-date.test.ts` pins it to `ZIsoDateOrDateTime`, the zod rule a field's default is saved under.
 */

// The time part is optional; with one, seconds and `Z` are required, and any number of decimals is allowed.
const ISO_DATE_OR_UTC_DATETIME =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?Z)?$/;

const getDaysInMonth = (year: number, month: number): number => {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
};

/**
 * Whether `value` is an ISO date (`2026-08-06`) or a UTC datetime (`2026-08-06T10:30:00Z`) on a day that
 * exists. Accepts exactly what `z.union([z.iso.date(), z.iso.datetime()])` accepts: no offset, no
 * zone-less datetime, no surrounding whitespace.
 */
export const isIsoDateOrUtcDatetime = (value: string): boolean => {
  const match = ISO_DATE_OR_UTC_DATETIME.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  return month >= 1 && month <= 12 && day >= 1 && day <= getDaysInMonth(year, month);
};
