import { getShowSurveyId } from "@/lib/survey/show";
import type { TUnfinishedState } from "@/types/survey";
import { isDismissed, rememberDismissed } from "@/web/dismissed-creatives";
import { holdsKey, isFinishLaterOn } from "@/web/finish-later";

/**
 * Showing an unfinished survey again (Finish later, ADR 0121). While this browser can continue it, its Display
 * options, cooldown and share of visitors don't count; its trigger, segment, Show when and language do. Closed
 * unfinished, it stays away for the rest of the visit, like a closed Banner.
 */

export const getUnfinishedState = (surveyId: string): TUnfinishedState | undefined => {
  if (!holdsKey(surveyId)) return undefined;
  return isDismissed(surveyId) ? "closed" : "unfinished";
};

/**
 * The survey is closing. Kept whether or not the browser holds a key by now: the save that brings one can
 * still be on its way, and without a key this counts for nothing.
 */
export const rememberClosed = (surveyId: string): void => {
  if (isFinishLaterOn(surveyId)) rememberDismissed(surveyId);
};

/** `survey.closing`: sent at once, since the visitor can leave the page before `survey.closed`. */
export const handleSurveyClosing = (showId: string): void => {
  const surveyId = getShowSurveyId(showId);
  if (surveyId) rememberClosed(surveyId);
};
