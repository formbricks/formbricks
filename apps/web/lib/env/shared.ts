import { z } from "zod";
import { isValidIanaTimeZone } from "@formbricks/types/common";

export const isHttpUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
};

export const ZSurveySchedulingTimeZone = z.string().trim().min(1).refine(isValidIanaTimeZone, {
  message: "SURVEY_SCHEDULING_TIME_ZONE must be a valid IANA time zone",
});

export const ZSurveySchedulingLocalHour = z.coerce.number().int().min(0).max(23);

export const ZSurveySchedulingLocalMinute = z.coerce.number().int().min(0).max(59);

export const emptyStringToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

export const ZOptionalNonEmptyString = z.preprocess(
  emptyStringToUndefined,
  z.string().trim().min(1).optional()
);

/**
 * Blank normalizes to unset, but a non-blank value is kept VERBATIM — no `.trim()`, which in zod is a
 * transform and would rewrite the parsed value. For a secret that is fatal: an instance whose value
 * carries a trailing newline (what `kubectl create secret --from-file` stores, and what the chart
 * faithfully round-trips through `b64dec`) has been signing with the untrimmed string, so trimming it
 * here would invalidate every session and every outstanding invite and verification link.
 */
export const ZOptionalVerbatimSecret = z.preprocess(emptyStringToUndefined, z.string().min(1).optional());

/** Truthiness, not `!== undefined`: a blank secret must count as missing here too. */
export const hasValue = (value: string | undefined): value is string => Boolean(value?.trim());

export const SDK_SURVEY_LIMIT_ERROR = "SDK_SURVEY_LIMIT must be a whole number from 1 to 150";
