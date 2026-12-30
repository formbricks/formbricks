import { getExtensions } from "@/lib/common/extensions";
import { Logger } from "@/lib/common/logger";
import type {
  TRendererCustomCss,
  TSurveyStyling,
  TTargetingSurvey,
  TUserState,
  TWorkspaceState,
  TWorkspaceStateSettings,
  TWorkspaceStateSurvey,
  TWorkspaceStyling,
} from "@/types/config";
import type { TDebugSurveyExclusion } from "@/types/debug";
import type { Result } from "@/types/error";

// Helper function to calculate difference in days between two dates
export const diffInDays = (date1: Date, date2: Date): number => {
  const diffTime = Math.abs(date2.getTime() - date1.getTime());
  return Math.floor(diffTime / (1000 * 60 * 60 * 24));
};

export const wrapThrows =
  <T, A extends unknown[]>(fn: (...args: A) => T): ((...args: A) => Result<T>) =>
  (...args: A): Result<T> => {
    try {
      return {
        ok: true,
        data: fn(...args),
      };
    } catch (error) {
      return {
        ok: false,
        error: error as Error,
      };
    }
  };

export const wrapThrowsAsync =
  <T, A extends unknown[]>(fn: (...args: A) => Promise<T>) =>
  async (...args: A): Promise<Result<T>> => {
    try {
      return {
        ok: true,
        data: await fn(...args),
      };
    } catch (error) {
      return {
        ok: false,
        error: error as Error,
      };
    }
  };

/**
 * Detect whether a survey's segment has filters. Handles both the current
 * minimal shape (`{ id, hasFilters }`) and the legacy shape with a `filters`
 * array — older SDKs cached the full segment in localStorage and may still be
 * read back here within the cache window after an SDK upgrade.
 */
export const surveyHasSegmentFilters = (survey: TTargetingSurvey): boolean => {
  const segment = survey.segment as { hasFilters?: boolean; filters?: unknown[] } | null | undefined;
  if (!segment) return false;
  if (typeof segment.hasFilters === "boolean") return segment.hasFilters;
  return Array.isArray(segment.filters) && segment.filters.length > 0;
};

/** Why a survey is dropped before any trigger fires. The debug panel shows it to explain a no-show. */
type TSurveyExclusionReason = TDebugSurveyExclusion;

/**
 * `displayOnce` hides a survey after its first display. With days (ADR 0128) it comes back once every own
 * display is that many full days old, until there is a response. Every display is checked, not the last
 * one: server and browser displays are merged, so the list is not in date order.
 */
const getDisplayOnceExclusion = (
  days: TTargetingSurvey["displayIntervalDays"],
  ownDisplays: TUserState["data"]["displays"],
  hasResponded: boolean
): TSurveyExclusionReason | null => {
  if (!days) return ownDisplays.length === 0 ? null : "alreadyDisplayed";
  if (hasResponded) return "alreadyResponded";
  const isInsideInterval = ownDisplays.some(
    ({ createdAt }) => diffInDays(new Date(), new Date(createdAt)) < days
  );
  return isInsideInterval ? "insideDisplayInterval" : null;
};

const getDisplayOptionExclusion = (
  survey: TTargetingSurvey,
  userState: TUserState
): TSurveyExclusionReason | null => {
  const { displays, responses } = userState.data;
  const ownDisplays = displays.filter((display) => display.surveyId === survey.id);
  const hasResponded = responses.includes(survey.id);

  switch (survey.displayOption) {
    case "respondMultiple":
      return null;
    case "displayOnce":
      return getDisplayOnceExclusion(survey.displayIntervalDays, ownDisplays, hasResponded);
    case "displayMultiple":
      return hasResponded ? "alreadyResponded" : null;
    case "displaySome":
      if (survey.displayLimit === null) return null;
      if (hasResponded) return "alreadyResponded";
      return ownDisplays.length < survey.displayLimit ? null : "displayLimitReached";
    default:
      // ENG-7620 #7: a value this SDK Core doesn't know hides only this survey. The old JS Core threw,
      // which left every survey out.
      logUnknownValueOnce(survey.id, "displayOption", String(survey.displayOption));
      return "unknownValue";
  }
};

const loggedUnknownValues = new Set<string>();

/** Filtering runs on every state change, so each unknown value is logged once per run. */
const logUnknownValueOnce = (surveyId: string, field: string, value: string): void => {
  const key = `${surveyId}:${field}:${value}`;
  if (loggedUnknownValues.has(key)) return;
  loggedUnknownValues.add(key);
  Logger.getInstance().warn(`Survey "${surveyId}" is hidden: unknown ${field} "${value}" from the server`);
};

// The cooldown counts from the visitor's last display of ANY survey. `surveyId` stays on each stored
// display anyway: a survey's own days (`getDisplayOnceExclusion`) need it, so don't remove it.
const isInCooldown = (
  survey: TTargetingSurvey,
  workspace: TWorkspaceState,
  userState: TUserState
): boolean => {
  const { lastDisplayAt } = userState.data;
  if (!lastDisplayAt) return false;

  // The survey's own value wins, even 0; the workspace value applies only when set and non-zero.
  const cooldownDays = survey.recontactDays ?? (workspace.data.settings.recontactDays || null);
  if (cooldownDays === null) return false;

  return diffInDays(new Date(), new Date(lastDisplayAt)) < cooldownDays;
};

const isOutsideSegment = (survey: TTargetingSurvey, userState: TUserState): boolean => {
  const { segments, userId } = userState.data;
  // Anonymous visitors only see surveys whose segment has no filters.
  if (!userId) return surveyHasSegmentFilters(survey);
  return !(survey.segment?.id && segments.includes(survey.segment.id));
};

export const getSurveyExclusionReason = (
  survey: TTargetingSurvey,
  workspace: TWorkspaceState,
  userState: TUserState
): TSurveyExclusionReason | null => {
  // An unfinished survey this browser or app can continue shows again (Finish later, ADR 0121).
  const unfinished = getExtensions().getUnfinishedState?.(survey.id);
  if (unfinished === "closed") return "closedUnfinished";
  if (!unfinished) {
    const displayOptionExclusion = getDisplayOptionExclusion(survey, userState);
    if (displayOptionExclusion) return displayOptionExclusion;
    if (isInCooldown(survey, workspace, userState)) return "cooldown";
  }
  if (isOutsideSegment(survey, userState)) return "segment";
  return null;
};

/** The surveys this visitor can be shown at all: display option, cooldown and segment. */
export const filterSurveys = (workspace: TWorkspaceState, userState: TUserState): TTargetingSurvey[] =>
  workspace.data.surveys.filter((survey) => getSurveyExclusionReason(survey, workspace, userState) === null);

export const getStyling = (
  settings: TWorkspaceStateSettings,
  survey: TWorkspaceStateSurvey
): TWorkspaceStyling | TSurveyStyling => {
  // allow style overwrite is enabled from the workspace
  if (settings.styling.allowStyleOverwrite) {
    // survey style overwrite is disabled
    if (!survey.styling?.overwriteThemeStyling) {
      return settings.styling;
    }

    // survey style overwrite is enabled
    return survey.styling;
  }

  // allow style overwrite is disabled from the workspace
  return settings.styling;
};

/**
 * The renderer's explicit `customCss` prop (ENG-3552): the workspace CSS, sent once in the workspace
 * settings, plus this survey's own. Unlike `getStyling`, nothing here picks one object over the other:
 * the server already leaves out a survey's CSS while its style overrides are off. A state cached before
 * the server sent CSS simply has neither field, and the renderer then applies none.
 */
export const getCustomCss = (
  settings: TWorkspaceStateSettings,
  survey: TWorkspaceStateSurvey
): TRendererCustomCss => ({
  workspace: settings.customCss,
  survey: survey.customCss,
});

/**
 * Whether a survey with a display percentage shows this time (ENG-7620 #2): a roll from 0 up to (not
 * including) 100, shown when the roll is below the percentage, so 0 never shows and 100 always does. The
 * old JS Core showed on a roll equal to the percentage too. `Math.random`, because `crypto` is not in
 * the runtime baseline (ENG-7623 #3).
 */
export const shouldDisplayBasedOnPercentage = (displayPercentage: number): boolean =>
  Math.random() * 100 < displayPercentage;

/** ENG-7620 #2: `null` means no check, and a 0 never shows. The old JS Core treated 0 as "no check". */
export const isSampled = ({ displayPercentage }: TTargetingSurvey): boolean =>
  displayPercentage === null || shouldDisplayBasedOnPercentage(displayPercentage);

export const isNowExpired = (expirationDate: Date): boolean => new Date() >= expirationDate;
