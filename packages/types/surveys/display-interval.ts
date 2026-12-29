import { z } from "zod";
import type { TSurveyDisplayOption } from "./types";

export const MIN_DISPLAY_INTERVAL_DAYS = 1;
export const MAX_DISPLAY_INTERVAL_DAYS = 365;

/**
 * "Show at intervals until they respond" (ADR 0126): the days until a `displayOnce` survey may show the
 * same visitor again. `null` shows it only once. The one rule for which days are valid, however a survey
 * is saved.
 */
export const ZSurveyDisplayIntervalDays = z
  .number()
  .int()
  .min(MIN_DISPLAY_INTERVAL_DAYS)
  .max(MAX_DISPLAY_INTERVAL_DAYS)
  .nullable();

interface TDisplayIntervalFields {
  displayOption?: TSurveyDisplayOption;
  displayIntervalDays?: number | null;
}

/** The days that count for a survey: `null` unless its option is `displayOnce`, whatever is stored. */
export const getDisplayIntervalDays = ({
  displayOption,
  displayIntervalDays,
}: TDisplayIntervalFields): number | null =>
  displayOption === "displayOnce" ? (displayIntervalDays ?? null) : null;

/**
 * Empties the days of a survey with any other option than `displayOnce`. Every write passes its columns
 * through this, so days are cleared also when the caller has never heard of them. Only an API v3 update
 * doesn't need it: its document always names the days, and its schema refuses them beside another option.
 * Fields without a `displayOption`, or with `displayOnce`, stay as they are.
 */
export const clearUnusedDisplayInterval = <T extends TDisplayIntervalFields>(fields: T): T =>
  fields.displayOption === undefined || fields.displayOption === "displayOnce"
    ? fields
    : { ...fields, displayIntervalDays: null };
