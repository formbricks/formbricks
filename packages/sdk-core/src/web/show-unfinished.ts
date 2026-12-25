import { Config } from "@/lib/common/config";
import { emitDebugSurveyEvent } from "@/lib/common/debug";
import { getSurveyExclusionReason, isSampled } from "@/lib/common/utils";
import { getShowSurveyId } from "@/lib/survey/show";
import { getActiveState } from "@/lib/workspace/active-state";
import type { TTargetingSurvey } from "@/types/config";
import type { TUnfinishedState } from "@/types/survey";
import { forgetDismissedId, isDismissed, rememberDismissed } from "@/web/dismissed-creatives";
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

/** The survey is on screen again: an earlier close no longer counts, so going to another page doesn't hide it. */
export const forgetClosed = forgetDismissedId;

/** The survey the last trigger let through because it was unfinished. */
let letThroughId: string | null = null;

/**
 * A survey let through as unfinished can turn out to have nothing to continue: finished meanwhile, or its time
 * ran out. The rules it skipped at its trigger then count right before it shows.
 */
export const passesSkippedRules = (
  survey: TTargetingSurvey,
  action: string | undefined,
  stage: "trigger" | "beforeShow"
): boolean => {
  const isUnfinished = getUnfinishedState(survey.id) === "unfinished";
  if (stage === "trigger") {
    letThroughId = isUnfinished ? survey.id : null;
    return true;
  }
  if (letThroughId !== survey.id || isUnfinished) return true;

  const config = Config.getInstance().get();
  const exclusion = getSurveyExclusionReason(survey, getActiveState(config), config.user);
  if (!exclusion && isSampled(survey)) return true;
  emitDebugSurveyEvent({
    surveyId: survey.id,
    action,
    stage,
    ...(exclusion ? { outcome: "excluded", exclusion } : { outcome: "notSampled" }),
  });
  return false;
};
