import type { TPopupSkipReason } from "@formbricks/creatives";
import type { TDeviceInfo, TShowConditions, TVisitSnapshot } from "@formbricks/types/show-conditions";
import type { TShowConditionsEvaluation } from "@formbricks/types/show-conditions-evaluate";

/**
 * The payload of the `formbricks_debug` event, which the debug panel (`formbricks-debug.js`) receives
 * through `formbricks.on()`. Both ship from the same instance but are cached separately, so the panel
 * must tolerate fields it does not know and fields that are missing.
 */

/** Why a survey was dropped before any trigger fired. */
export type TDebugSurveyExclusion =
  | "alreadyDisplayed"
  /** Shown within its own number of days, not the Cooldown Period's (ADR 0128). */
  | "insideDisplayInterval"
  | "alreadyResponded"
  | "displayLimitReached"
  | "cooldown"
  | "segment"
  /** Closed before it was finished: away for the rest of the visit, or until the app restarts (Finish later). */
  | "closedUnfinished"
  /** A value from the server this SDK Core doesn't know (ENG-7620 #7). */
  | "unknownValue";

export type TDebugSurveyOutcome =
  | "excluded"
  | "conditionsFailed"
  /** The stored conditions could not be read, so the survey stays hidden. */
  | "conditionsUnreadable"
  | "conditionsPassed"
  | "notSampled"
  | "anotherSurveyOpen"
  /** The survey passed, but fetching it in full failed (ENG-7905), so nothing opened. */
  | "fetchFailed"
  | "shown";

/** Why a survey fetch failed: the HTTP status, or what happened instead of one. */
export type TDebugFetchError = number | "timeout" | "network" | "invalidResponse";

export interface TDebugSurveyEvent {
  type: "survey";
  at: number;
  surveyId: string;
  /** The trigger (action name) that fired. */
  action?: string;
  /** `beforeShow` is the second condition check, right before the survey appears (after any delay). */
  stage: "trigger" | "beforeShow";
  outcome: TDebugSurveyOutcome;
  exclusion?: TDebugSurveyExclusion;
  /** With `shown`: this browser or app holds an unfinished response, so the display rules were skipped. */
  isUnfinished?: boolean;
  /** With `fetchFailed`. */
  fetchError?: TDebugFetchError;
  /** The survey's conditions, so the panel can describe each result rather than show bare ids. */
  showConditions?: TShowConditions;
  conditions?: TShowConditionsEvaluation;
}

export interface TDebugVisitEvent {
  type: "visit";
  at: number;
  visit: TVisitSnapshot | null;
  device: TDeviceInfo;
}

/**
 * What became of a Pop-up on this page view: left out by its own rules (`TPopupSkipReason`), left out by
 * its survey's Display options, cooldown or segment (`excluded`, with `exclusion`), closed by the visitor
 * in this visit, skipped for a newer Pop-up or because the survey slot was taken, its survey's fetch
 * failed, or shown. The SDK sends one on each decision, so the panel drops a repeat.
 */
export type TDebugPopupOutcome =
  | TPopupSkipReason
  | "excluded"
  | "dismissed"
  | "anotherPopup"
  | "slotTaken"
  | "fetchFailed"
  | "shown";

export interface TDebugPopupEvent {
  type: "popup";
  at: number;
  popupId: string;
  outcome: TDebugPopupOutcome;
  exclusion?: TDebugSurveyExclusion;
}

export type TDebugEvent = TDebugSurveyEvent | TDebugVisitEvent | TDebugPopupEvent;
