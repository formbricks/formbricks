import {
  MAX_DISPLAY_INTERVAL_DAYS,
  MIN_DISPLAY_INTERVAL_DAYS,
  getDisplayIntervalDays,
} from "@formbricks/types/surveys/display-interval";
import type { TSurvey } from "@formbricks/types/surveys/types";

/** What the picker offers. An interval survey is stored as `displayOnce` with days (ADR 0128). */
export type TRecontactOption = TSurvey["displayOption"] | "displayAtIntervals";

type TRecontactFields = Pick<TSurvey, "displayOption" | "displayIntervalDays">;

const DEFAULT_DISPLAY_INTERVAL_DAYS = 30;

export const getRecontactOption = (survey: TRecontactFields): TRecontactOption =>
  getDisplayIntervalDays(survey) ? "displayAtIntervals" : survey.displayOption;

/** The survey fields a picked option sets. */
export const pickRecontactOption = (
  option: TRecontactOption,
  displayLimit: number
): TRecontactFields & Partial<Pick<TSurvey, "displayLimit">> => {
  if (option === "displayAtIntervals") {
    return { displayOption: "displayOnce", displayIntervalDays: DEFAULT_DISPLAY_INTERVAL_DAYS };
  }
  return {
    displayOption: option,
    displayIntervalDays: null,
    ...(option === "displaySome" && { displayLimit }),
  };
};

/** What was typed, as whole days in the allowed range; null while there is no number to read yet. */
export const parseDisplayIntervalDays = (typed: string): number | null => {
  const days = Math.trunc(Number(typed));
  if (typed.trim() === "" || Number.isNaN(days)) return null;
  return Math.min(Math.max(days, MIN_DISPLAY_INTERVAL_DAYS), MAX_DISPLAY_INTERVAL_DAYS);
};

/**
 * What the days field shows while it is edited: the typed text, so it can be cleared before a new number is
 * typed. An undo changes the days under it, and then the field shows those.
 */
export const getDisplayIntervalDaysText = (typed: string | null, days: number): string =>
  typed !== null && (parseDisplayIntervalDays(typed) ?? days) === days ? typed : days.toString();
