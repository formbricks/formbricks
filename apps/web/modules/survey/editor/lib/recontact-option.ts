import {
  MAX_DISPLAY_INTERVAL_DAYS,
  MIN_DISPLAY_INTERVAL_DAYS,
  getDisplayIntervalDays,
} from "@formbricks/types/surveys/display-interval";
import type { TSurvey } from "@formbricks/types/surveys/types";

/** What the picker offers. An interval survey is stored as `displayOnce` with days (ADR 0126). */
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

/** What was typed, as whole days in the allowed range. */
export const parseDisplayIntervalDays = (typed: string): number => {
  const days = Math.trunc(Number(typed)) || MIN_DISPLAY_INTERVAL_DAYS;
  return Math.min(Math.max(days, MIN_DISPLAY_INTERVAL_DAYS), MAX_DISPLAY_INTERVAL_DAYS);
};
