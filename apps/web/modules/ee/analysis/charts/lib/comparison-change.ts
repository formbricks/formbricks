import { parseLocalDay } from "@/lib/utils/datetime";
import {
  type TMeasureFormat,
  formatMeasureValue,
  getMeasureFormat,
} from "@/modules/ee/analysis/charts/lib/measure-format";
import { isRealIsoDate } from "@/modules/ee/analysis/dashboards/lib/dashboard-date-filter";
import type { TPeriod } from "@/modules/ee/analysis/lib/comparison-period";

/** Whether a rise in a measure is good news (1) or bad news (-1). A measure not listed is neither. */
const RISE_IS_GOOD = new Map<string, 1 | -1>([
  ["FeedbackRecords.npsScore", 1],
  ["FeedbackRecords.npsAverage", 1],
  ["FeedbackRecords.npsPromoterPercent", 1],
  ["FeedbackRecords.npsDetractorPercent", -1],
  ["FeedbackRecords.csatScore", 1],
  ["FeedbackRecords.csatAverage", 1],
  ["FeedbackRecords.csatSatisfiedPercent", 1],
  ["FeedbackRecords.csatDissatisfiedPercent", -1],
  ["FeedbackRecords.ratingAverage", 1],
  ["FeedbackRecords.sentimentAverage", 1],
]);

/** Measures whose change is a number of points: a score, or a share on 0–100. */
const POINT_FORMATS: ReadonlySet<TMeasureFormat> = new Set(["integer", "percent"]);

export type TComparisonChange = {
  direction: "up" | "down" | "none";
  tone: "good" | "bad" | "neutral";
  /** Signed and in the measure's own format: "+10", "−0.3", "±0". */
  amount: string;
  /** Whether `amount` counts points rather than answers or an average. */
  isPoints: boolean;
};

const MINUS = "\u2212";
const PLUS_MINUS = "\u00b1";

/** One over the smallest step `formatMeasureValue` prints per format. */
const PRINTED_SCALE: Record<TMeasureFormat, number> = {
  integer: 1,
  percent: 1,
  count: 1,
  decimal: 10,
  default: 100,
};

const roundAsPrinted = (value: number, format: TMeasureFormat): number => {
  const scale = PRINTED_SCALE[format];
  return (Math.sign(value) * Math.round(Math.abs(value) * scale)) / scale;
};

/** The change between two values of a measure, as the line under a Big number shows it (ENG-8315). */
export const getComparisonChange = (
  measureId: string,
  current: number,
  earlier: number,
  locale: string | undefined
): TComparisonChange => {
  const format = getMeasureFormat(measureId);
  const isPoints = POINT_FORMATS.has(format);
  // Between the two values as they are printed, so 50 and 50 never read as "+1".
  const difference = roundAsPrinted(current, format) - roundAsPrinted(earlier, format);
  // Points are printed whole, like the score itself, and never as "%": a share going from 50% to 55% rose
  // by 5 points, which is 10%.
  const print = (value: number) =>
    formatMeasureValue(isPoints ? "FeedbackRecords.npsScore" : measureId, value, locale);
  const size = print(Math.abs(difference));

  // A change too small to print is no change to the reader.
  if (size === print(0)) {
    return { direction: "none", tone: "neutral", amount: `${PLUS_MINUS}${size}`, isPoints };
  }
  const rose = difference > 0;
  const goodness = (RISE_IS_GOOD.get(measureId) ?? 0) * (rose ? 1 : -1);
  let tone: TComparisonChange["tone"] = "neutral";
  if (goodness > 0) tone = "good";
  if (goodness < 0) tone = "bad";
  return { direction: rose ? "up" : "down", tone, amount: `${rose ? "+" : MINUS}${size}`, isPoints };
};

/**
 * A period as people read it: "Nov 1 – 25, 2026". One with a time of day ("last 24 hours") shows its times in
 * `timeZone`, the organization's.
 */
export const formatPeriod = ({ from, to }: TPeriod, locale: string, timeZone: string): string => {
  if (isRealIsoDate(from) && isRealIsoDate(to)) {
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).formatRange(
      parseLocalDay(from),
      parseLocalDay(to)
    );
  }
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone }).formatRange(
    new Date(from),
    new Date(to)
  );
};
