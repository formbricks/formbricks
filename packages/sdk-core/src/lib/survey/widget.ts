import { errorName } from "@formbricks/types/error-handlers";
import { getStartInfo } from "@/bridge/host";
import { type TTimerId } from "@/bridge/timers";
import { Config } from "@/lib/common/config";
import { emitDebugSurveyEvent } from "@/lib/common/debug";
import { FORMBRICKS_EVENTS, emitFormbricksEvent } from "@/lib/common/events";
import { getExtensions } from "@/lib/common/extensions";
import { Logger } from "@/lib/common/logger";
import { TimeoutStack } from "@/lib/common/timeout-stack";
import { filterSurveys, isSampled } from "@/lib/common/utils";
import { chooseSurveyLanguage } from "@/lib/survey/language";
import {
  closeOpenShows,
  openShows,
  openSurveyIds,
  rememberClosedShow,
  startShow,
  waitAndFetch,
} from "@/lib/survey/show";
import { getActiveState } from "@/lib/workspace/active-state";
import { type TTargetingSurvey, type TWorkspaceStateSurvey } from "@/types/config";
import { type TTrackProperties } from "@/types/survey";

let isSurveyRunning = false;

export const setIsSurveyRunning = (value: boolean): void => {
  isSurveyRunning = value;
};

/** Whether the survey slot is taken: a survey open or waiting out its delay, or a Pop-up open (web). */
export const getIsSurveyRunning = (): boolean => isSurveyRunning;

const passesShowConditions = (
  survey: TTargetingSurvey,
  action: string | undefined,
  stage: "trigger" | "beforeShow"
): boolean => getExtensions().passesShowConditions?.(survey, action, stage) ?? true;

/** Why a survey from the Targeting list was scheduled but never showed (ADR 0101). */
export type TNotShownReason = "fetchFailed" | "calledOff";

/**
 * ENG-7620 #5: the surveys one tracked action matched, in the server's order. The first that passes every
 * check shows; one that fails a check hands over to the next. A fetch that fails (ADR 0101) is such a
 * check, but it ends after this returns, so the surveys after it get their turn then.
 */
export const triggerSurveys = async (
  surveys: readonly TTargetingSurvey[],
  action: string,
  properties?: TTrackProperties
): Promise<void> => {
  for (const [index, survey] of surveys.entries()) {
    await triggerSurvey(survey, action, properties, (reason) => {
      if (reason !== "fetchFailed") return;
      // Read again: the state may have been refreshed while the fetch was out.
      const restIds = new Set(surveys.slice(index + 1).map(({ id }) => id));
      const rest = Config.getInstance()
        .get()
        .filteredSurveys.filter(({ id }) => restIds.has(id));
      void triggerSurveys(rest, action, properties);
    });
  }
};

export const triggerSurvey = async (
  survey: TTargetingSurvey,
  action?: string,
  properties?: TTrackProperties,
  onNotShown?: (reason: TNotShownReason) => void
): Promise<void> => {
  const logger = Logger.getInstance();

  // ENG-7620 #6: one survey at a time. While one is open or waiting out its delay, a new match is
  // ignored and logged, before any other check spends a roll on it. `letThroughId`
  // (`finish-later.ts`) relies on it: it remembers one trigger.
  if (isSurveyRunning) {
    logger.debug("A survey is already running. Skipping.");
    emitDebugSurveyEvent({ surveyId: survey.id, action, stage: "trigger", outcome: "anotherSurveyOpen" });
    return;
  }

  // Web build: before the percentage draw, so only visitors who qualify are sampled (ENG-3875), and
  // before `renderWidget` takes `isSurveyRunning`, so a survey that fails here never blocks the next one.
  if (!passesShowConditions(survey, action, "trigger")) return;

  // An unfinished survey was already sampled when it first showed.
  if (getExtensions().getUnfinishedState?.(survey.id) !== "unfinished" && !isSampled(survey)) {
    logger.debug(`Survey display of "${survey.id}" skipped based on displayPercentage.`);
    emitDebugSurveyEvent({ surveyId: survey.id, action, stage: "trigger", outcome: "notSampled" });
    return;
  }

  // Passed straight through, unfiltered: the Embedded Data ingest contract lives in the renderer
  // (ENG-1845/2472), so SDK Core is a dumb pipe.
  await renderWidget(survey, action, properties?.hiddenFields, undefined, onNotShown);
};

/**
 * The language a survey renders in, or `null` to skip it. An explicit language (`setLanguage()`) that
 * matches nothing skips the survey; the shell's preferred languages (`start.preferredLanguages`, browser
 * or device) apply only when no explicit language is set and the survey uses the respondent's language.
 */
export const resolveDisplayLanguage = (
  survey: TTargetingSurvey,
  language: string | undefined
): string | null =>
  chooseSurveyLanguage(survey, {
    explicit: language,
    browser: survey.autoSelectLanguage ? [...(getStartInfo()?.preferredLanguages ?? [])] : [],
  });

/**
 * Shows a survey: after its delay, SDK Core sends `survey.show` and the shell draws it. Resolves once the
 * survey is scheduled, since a delay can still call it off long after. `onNotShown` hears when a survey
 * from the Targeting list ends without showing once its fetch returns.
 */
export const renderWidget = (
  survey: TTargetingSurvey,
  action?: string,
  hiddenFieldsObject?: TTrackProperties["hiddenFields"],
  /** Changes to the survey as the shell gets it, over the full survey. */
  shownAs?: Partial<TWorkspaceStateSurvey>,
  onNotShown?: (reason: TNotShownReason) => void
): Promise<boolean> =>
  Promise.resolve(scheduleSurvey(survey, action, hiddenFieldsObject, shownAs, onNotShown));

/** Schedules the survey to show after its delay; `false` when a check skipped it. */
const scheduleSurvey = (
  survey: TTargetingSurvey,
  action?: string,
  hiddenFieldsObject?: TTrackProperties["hiddenFields"],
  shownAs?: Partial<TWorkspaceStateSurvey>,
  onNotShown?: (reason: TNotShownReason) => void
): boolean => {
  const logger = Logger.getInstance();
  const config = Config.getInstance();
  const timeoutStack = TimeoutStack.getInstance();

  if (isSurveyRunning) {
    logger.debug("A survey is already running. Skipping.");
    emitDebugSurveyEvent({ surveyId: survey.id, action, stage: "trigger", outcome: "anotherSurveyOpen" });
    return false;
  }

  setIsSurveyRunning(true);

  const release = (): void => {
    setIsSurveyRunning(false);
  };

  // ENG-7620 #1: the pending user updates were waited for before targeting (the command queue), so
  // there is no second check here. The old JS Core waited again and skipped a segment-filtered survey
  // when identification failed.

  if (survey.delay) {
    logger.debug(`Delaying survey "${survey.id}" by ${survey.delay.toString()} seconds.`);
  }

  const { language } = config.get().user.data;

  // Resolved before anything is scheduled, recorded or shown: a skip below leaves no display, event or
  // timeout behind, only the released `isSurveyRunning`.
  // ENG-7620 #14: a survey in a missing language never shows; that's a rule, so the reason is logged.
  const languageCode = resolveDisplayLanguage(survey, language);
  if (!languageCode) {
    logger.debug(`Survey "${survey.id}" is not available in specified language.`);
    release();
    return false;
  }

  const showAfterDelay = (fullSurvey: TWorkspaceStateSurvey): void => {
    // Web build: checked again right before it shows (ENG-3875), since time has passed since the check
    // in `triggerSurvey`.
    if (!passesShowConditions(survey, action, "beforeShow")) {
      timeoutStack.remove(timeoutId);
      release();
      return;
    }

    // First, before anything below can throw: from here the survey is on screen, so its TimeoutStack
    // entry must stop looking like a cancellable schedule (ENG-2849).
    timeoutStack.markFired(timeoutId);
    startShow(survey, fullSurvey, languageCode, { action, hiddenFieldsObject });
  };

  // ADR 0101: a survey from the Targeting list has no content, so it is fetched while its delay runs, and
  // shows once both are done. A creative's survey has no action, and goes in too: a second press calls
  // off a survey whose fetch is still out, like logout, a user switch or a page change do.
  const timeoutId: TTimerId = waitAndFetch(survey, survey.delay * 1000, action ?? "", {
    onReady: (fetched) => {
      try {
        showAfterDelay({ ...(fetched as TWorkspaceStateSurvey), ...shownAs });
      } catch (error) {
        // The shared bug "the survey showing flag gets stuck": SDK Core clears the flag when its own
        // renderer call throws, not only on `survey.closed` / `survey.failed`.
        // Its name only: a message can carry what the survey holds (CODING_STANDARDS.md, Errors).
        logger.error(`Survey "${survey.id}" could not be shown (${errorName(error)}).`);
        timeoutStack.remove(timeoutId);
        closeSurvey(survey.id);
      }
    },
    onFetchFailed: (error) => {
      // Skipped like a survey in a missing language: nothing opens, no display, no retry until the next
      // trigger. Logged as an error so it shows at the default log level: otherwise a survey that never
      // shows leaves no trace.
      logger.error(`Survey "${survey.id}" could not be fetched (${String(error)}). Skipping.`);
      emitDebugSurveyEvent({
        surveyId: survey.id,
        action,
        stage: "trigger",
        outcome: "fetchFailed",
        fetchError: error,
      });
      release();
      onNotShown?.("fetchFailed");
    },
    onCalledOff: () => onNotShown?.("calledOff"),
  });

  return true;
};

/**
 * `survey.closed` or `survey.failed`: exactly one of them ends every show (ENG-7623 #8). Either one
 * releases the one-survey-at-a-time guard, so a failed render can never leave it stuck.
 */
export const receiveSurveyEnd = (message: {
  type: "survey.closed" | "survey.failed";
  id: string;
  reason?: unknown;
}): void => {
  const show = openShows.get(message.id);
  if (!show) return;
  openShows.delete(message.id);
  // A failed show never reached the respondent, so nothing can finish on it. A finished one is kept too:
  // its display can still return late, since the renderer doesn't wait for it before the response.
  if (message.type === "survey.closed") {
    rememberClosedShow(message.id, show);
    getExtensions().onSurveyClosed?.(show.surveyId);
  }
  if (message.type === "survey.failed") {
    Logger.getInstance().warn(
      `Survey "${show.surveyId}" could not be shown: ${typeof message.reason === "string" ? message.reason : "unknown reason"}`
    );
  }
  closeSurvey(show.surveyId);
};

/**
 * Closes the open survey, or the one `surveyId` names. With no argument (logout, a user switch, a forced
 * setup) SDK Core also tells the shell to take every open survey off the screen, and calls off the
 * surveys still waiting out their delay: they were picked for the user that just left.
 */
export const closeSurvey = (surveyId?: string): void => {
  const config = Config.getInstance();

  if (surveyId === undefined) {
    // Web build: an open Pop-up goes too, and ends its survey's show itself.
    getExtensions().onSurveysClosed?.();
    closeOpenShows();
    const timeoutStack = TimeoutStack.getInstance();
    for (const { timeoutId, fired } of timeoutStack.getTimeouts()) {
      if (!fired) timeoutStack.remove(timeoutId);
    }
  }

  const filteredSurveys = filterSurveys(getActiveState(config.get()), config.get().user);

  config.update({ ...config.get(), filteredSurveys });

  setIsSurveyRunning(false);

  // Last, so host handlers observe settled state. The delete both drops the survey and answers "was it
  // still open?", which is what keeps this exactly once per shown survey.
  for (const closedSurveyId of surveyId === undefined ? [...openSurveyIds] : [surveyId]) {
    if (!openSurveyIds.delete(closedSurveyId)) continue;
    emitFormbricksEvent(FORMBRICKS_EVENTS.surveyClosed, { surveyId: closedSurveyId });
  }
};
