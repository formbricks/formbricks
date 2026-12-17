import { getStartInfo, isDebugEnabled, sendToShell } from "@/bridge/host";
import { type TTimerId, startTimer } from "@/bridge/timers";
import { type TSurveyProps } from "@/bridge/types";
import { ApiClient } from "@/lib/common/api";
import { getAppearance } from "@/lib/common/appearance";
import { Config } from "@/lib/common/config";
import { emitDebugSurveyEvent } from "@/lib/common/debug";
import { FORMBRICKS_EVENTS, emitFormbricksEvent } from "@/lib/common/events";
import { getExtensions } from "@/lib/common/extensions";
import { Logger } from "@/lib/common/logger";
import { TimeoutStack } from "@/lib/common/timeout-stack";
import { filterSurveys, getCustomCss, getStyling, shouldDisplayBasedOnPercentage } from "@/lib/common/utils";
import { buildDisplayHiddenFields } from "@/lib/survey/embedded-data";
import { chooseSurveyLanguage } from "@/lib/survey/language";
import { UpdateQueue } from "@/lib/user/update-queue";
import { getActiveState } from "@/lib/workspace/active-state";
import { type TTargetingSurvey, type TUserState, type TWorkspaceStateSurvey } from "@/types/config";
import { type TTrackProperties } from "@/types/survey";

let isSurveyRunning = false;

// The surveys currently on screen, so each "formbricks_survey_closed" can name its own. Normally
// one, since `isSurveyRunning` is held for as long as a survey is up (ENG-2849). Ids are added when the
// survey is handed to the shell — after the delay, after every skip check — so a survey that was never
// shown never reports a close.
const openSurveyIds = new Set<string>();

/** Each `survey.show` the shell has not ended yet: show id → the survey and its callbacks. */
interface TOpenShow {
  surveyId: string;
  onDisplayCreated: () => void;
  onResponseCreated: (responseId?: string) => void;
  onFinished: (responseId?: string) => void;
  /** Set once `survey.finished` arrived, so a show finishes at most once. */
  isFinished?: boolean;
}
const openShows = new Map<string, TOpenShow>();
/**
 * Shows the shell ended with `survey.closed`, most recent last. The callbacks are not ends: the renderer
 * reports what the server saved once the save returns, which can be after the respondent (or the ending
 * card) closed the survey. A late callback for one of these still counts (ENG-8211), and a late
 * `finished` only once. Forgotten when the user leaves, so it can't write into the next user's state.
 */
const closedShows = new Map<string, TOpenShow>();
const MAX_CLOSED_SHOWS = 10;
let nextShowId = 0;

export const setIsSurveyRunning = (value: boolean): void => {
  isSurveyRunning = value;
};

/** Whether the survey slot is taken: a survey open or waiting out its delay, or a Pop-up open (web). */
export const getIsSurveyRunning = (): boolean => isSurveyRunning;

/** The surveys on screen. */
export const getOpenSurveyIds = (): string[] => [...openSurveyIds];

type TInteractionSource = keyof NonNullable<TTargetingSurvey["interactionRefresh"]>;

/**
 * Refresh server-computed segment membership after a survey interaction (display / response / finish).
 *
 * A `surveyInteraction` segment can change who a contact is in the moment they interact (e.g. "have
 * seen X", "have completed X"), so we pull fresh `segments` instead of waiting for the state TTL.
 * But that refresh is a heavy `/user` recompute, so it is:
 *   - Gated per survey and per event via `survey.interactionRefresh`: only interactions that can
 *     actually change some live survey's membership trigger a refetch.
 *   - Routed through the UpdateQueue instead of a raw `sendUpdates`: the display → response → finish
 *     burst coalesces into a single debounced call.
 *
 * No-op for anonymous users (no `userId`) and when the interaction can't change membership.
 */
const refreshSegmentsAfterInteraction = (
  userId: string | null,
  survey: TTargetingSurvey,
  source: TInteractionSource
): void => {
  if (!userId) return;

  const shouldRefresh = survey.interactionRefresh?.[source] ?? false;
  if (!shouldRefresh) return;

  const updateQueue = UpdateQueue.getInstance();
  updateQueue.updateUserId(userId);
  void updateQueue.processUpdates().catch(() => undefined);
};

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
  // ignored and logged, before any other check spends a roll on it.
  if (isSurveyRunning) {
    logger.debug("A survey is already running. Skipping.");
    emitDebugSurveyEvent({ surveyId: survey.id, action, stage: "trigger", outcome: "anotherSurveyOpen" });
    return;
  }

  // Web build: before the percentage draw, so only visitors who qualify are sampled (ENG-3875), and
  // before `renderWidget` takes `isSurveyRunning`, so a survey that fails here never blocks the next one.
  if (!passesShowConditions(survey, action, "trigger")) return;

  // ENG-7620 #2: `null` means no check, and a 0 never shows. The old JS Core treated 0 as "no check".
  if (survey.displayPercentage !== null && !shouldDisplayBasedOnPercentage(survey.displayPercentage)) {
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
 * matches nothing skips the survey; the shell's preferred languages (`start.preferredLanguages`, web only)
 * apply only when no explicit language is set and the survey uses browser language.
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

  const { appUrl, workspaceId, targeting } = config.get();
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

  // ADR 0101: a survey from the Targeting list has no content, so it is fetched now, while its delay
  // runs, and shows once both are done. A survey from `/environment` is complete already.
  let fullSurvey: TWorkspaceStateSurvey | null = targeting
    ? null
    : { ...(survey as TWorkspaceStateSurvey), ...shownAs };
  let hasDelayEnded = false;

  const showWhenReady = (): void => {
    if (!hasDelayEnded || !fullSurvey) return;
    try {
      showAfterDelay(fullSurvey);
    } catch (error) {
      // The shared bug "the survey showing flag gets stuck": SDK Core clears the flag when its own
      // renderer call throws, not only on `survey.closed` / `survey.failed`.
      logger.error(
        `Survey "${survey.id}" could not be shown: ${error instanceof Error ? error.message : String(error)}`
      );
      timeoutStack.remove(timeoutId);
      closeSurvey(survey.id);
    }
  };

  const timeoutId: TTimerId = startTimer(() => {
    hasDelayEnded = true;
    showWhenReady();
  }, survey.delay * 1000);

  // A creative's survey has no action, and goes in too: a second press calls off a survey whose fetch is
  // still out, like logout, a user switch or a page change do.
  timeoutStack.add(action ?? "", timeoutId);

  // Called off while the fetch is out: the entry left the stack, and whoever called it off released the guard.
  const isStillScheduled = (): boolean =>
    timeoutStack.getTimeouts().some((timeout) => timeout.timeoutId === timeoutId);

  if (!fullSurvey) {
    void new ApiClient({ appUrl, workspaceId, isDebug: isDebugEnabled() })
      .getSurvey(survey.id)
      .then((fetched) => {
        if (!isStillScheduled()) {
          onNotShown?.("calledOff");
          return;
        }
        if (!fetched.ok) {
          // Skipped like a survey in a missing language: nothing opens, no display, no retry until the
          // next trigger. Logged as an error so it shows at the default log level: otherwise a survey
          // that never shows leaves no trace.
          logger.error(`Survey "${survey.id}" could not be fetched (${String(fetched.error)}). Skipping.`);
          emitDebugSurveyEvent({
            surveyId: survey.id,
            action,
            stage: "trigger",
            outcome: "fetchFailed",
            fetchError: fetched.error,
          });
          timeoutStack.remove(timeoutId);
          release();
          onNotShown?.("fetchFailed");
          return;
        }
        fullSurvey = { ...fetched.data, ...shownAs };
        showWhenReady();
      });
  }

  return true;
};

/** A survey shown inside a Pop-up (web): its show goes out through `send`, with the Pop-up's own hooks. */
export interface TPopupShow {
  creativeId: string;
  /** Hands the show to the shell; `false` when it didn't take it. */
  send: (id: string, props: TSurveyProps) => boolean;
  /** The first answers were saved: a response exists. */
  onResponseCreated: () => void;
  onFinished: () => void;
}

/**
 * Puts a survey on screen now: builds its props, records it as open and hands it to the shell. Every
 * check is done by the caller. Throws when the shell didn't take it, so the caller clears the flag.
 */
const startShow = (
  survey: TTargetingSurvey,
  fullSurvey: TWorkspaceStateSurvey,
  languageCode: string,
  options: {
    action?: string;
    hiddenFieldsObject?: TTrackProperties["hiddenFields"];
    popup?: TPopupShow;
  }
): void => {
  const config = Config.getInstance();
  const { action, hiddenFieldsObject, popup } = options;
  const { settings } = getActiveState(config.get()).data;
  const workspaceOverwrites = survey.workspaceOverwrites ?? {};
  const clickOutside = workspaceOverwrites.clickOutsideClose ?? settings.clickOutsideClose;
  const overlay = workspaceOverwrites.overlay ?? settings.overlay;
  const placement = workspaceOverwrites.placement ?? settings.placement;
  const isBrandingEnabled = settings.inAppSurveyBranding;

  const sharedProps: TSurveyProps = {
    appearance: getAppearance(),
    appUrl: config.get().appUrl,
    workspaceId: config.get().workspaceId,
    contactId: config.get().user.data.contactId ?? undefined,
    survey: fullSurvey,
    isBrandingEnabled,
    clickOutside,
    overlay,
    languageCode,
    placement,
    styling: getStyling(settings, fullSurvey),
    // Both scopes from the cached workspace state; the renderer applies CSS from this prop only.
    customCss: getCustomCss(settings, fullSurvey),
    // The ambient Embedded Data bag (ENG-1844) under the per-trigger `track({ hiddenFields })`
    // values, snapshotted here at the moment the survey shows.
    hiddenFieldsRecord: buildDisplayHiddenFields(hiddenFieldsObject),
  };
  // Web build: the props only the web renderer takes (the action, the visit, reCAPTCHA, page font).
  const extended = getExtensions().extendSurveyProps?.(sharedProps, fullSurvey, action) ?? sharedProps;
  // Its Display and response record the Pop-up that holds it (ADR 0008).
  const props = popup ? { ...extended, creativeId: popup.creativeId } : extended;

  // After the props are built, so a survey whose props can't be built reports neither event.
  openSurveyIds.add(survey.id);

  // Paired with "formbricks_survey_closed" off the same set, so a host counting opens against closes
  // cannot drift (a show the shell refuses closes too). Not gated on the display POST: what was
  // persisted is the dashboard's Displays count; this event is what the respondent saw.
  emitFormbricksEvent(FORMBRICKS_EVENTS.surveyShown, { surveyId: survey.id });
  emitDebugSurveyEvent({ surveyId: survey.id, action, stage: "trigger", outcome: "shown" });

  // Both `responseCreated` and `finished` record the response, since after a close a shell may forward
  // only `finished` (Android). Once per show, so getting both stores it once.
  let isResponseRecorded = false;
  const recordResponse = (): void => {
    if (isResponseRecorded) return;
    isResponseRecorded = true;
    const responses = config.get().user.data.responses;
    const newPersonState: TUserState = {
      ...config.get().user,
      data: {
        ...config.get().user.data,
        responses: [...responses, survey.id],
      },
    };

    const filteredSurveys = filterSurveys(getActiveState(config.get()), newPersonState);

    config.update({
      ...config.get(),
      user: newPersonState,
      filteredSurveys,
    });
  };

  showSurvey(props, popup?.send ?? sendSurveyShow, {
    surveyId: survey.id,
    onDisplayCreated: () => {
      const existingDisplays = config.get().user.data.displays;
      const newDisplay = { surveyId: survey.id, createdAt: new Date() };
      const displays = [...existingDisplays, newDisplay];
      const previousConfig = config.get();

      const updatedUserState: TUserState = {
        ...previousConfig.user,
        data: {
          ...previousConfig.user.data,
          displays,
          lastDisplayAt: new Date(),
        },
      };

      const filteredSurveys = filterSurveys(getActiveState(previousConfig), updatedUserState);

      config.update({
        ...previousConfig,
        user: updatedUserState,
        filteredSurveys,
      });

      // A new display can flip "have seen X" / "have not seen X" segments.
      refreshSegmentsAfterInteraction(previousConfig.user.data.userId, survey, "onDisplay");
    },
    onResponseCreated: (responseId?: string) => {
      recordResponse();
      popup?.onResponseCreated();

      // A created response flips "have started responding to X" segments.
      refreshSegmentsAfterInteraction(config.get().user.data.userId, survey, "onResponse");

      // finished: false — completion gets its own emit in onFinished below. `responseId` is the
      // renderer's server-acknowledged id.
      emitFormbricksEvent(FORMBRICKS_EVENTS.responseSubmitted, {
        surveyId: survey.id,
        responseId,
        finished: false,
      });
    },
    onFinished: (responseId?: string) => {
      recordResponse();

      // Survey completion flips "have completed X" (and clears "have not completed X") segments.
      refreshSegmentsAfterInteraction(config.get().user.data.userId, survey, "onFinished");

      emitFormbricksEvent(FORMBRICKS_EVENTS.responseSubmitted, {
        surveyId: survey.id,
        responseId,
        finished: true,
      });
      // Last: a Pop-up that closes now reports its survey closed after it reported it finished.
      popup?.onFinished();
    },
  });
};

/**
 * Shows the survey a Pop-up holds inside it (spec 8.1): the Pop-up has done every check of its own, and
 * of the survey's only its Display options, cooldown, segment and language apply. Its Display and response
 * count as the survey's, so cooldowns and Display options see them. Throws when the shell didn't take it.
 */
export const showSurveyInPopup = (
  survey: TTargetingSurvey,
  fullSurvey: TWorkspaceStateSurvey,
  languageCode: string,
  popup: TPopupShow
): void => {
  startShow(survey, fullSurvey, languageCode, { popup });
};

const sendSurveyShow = (id: string, props: TSurveyProps): boolean =>
  sendToShell({ type: "survey.show", id, props });

/** Hands the survey to the shell. Throws when the shell didn't take it, so the caller clears the flag. */
const showSurvey = (
  props: TSurveyProps,
  send: (id: string, props: TSurveyProps) => boolean,
  show: TOpenShow
): void => {
  nextShowId += 1;
  const id = `survey-${nextShowId.toString()}`;
  openShows.set(id, show);
  if (send(id, props)) return;
  openShows.delete(id);
  throw new Error("the shell did not take survey.show");
};

/**
 * `survey.displayCreated`, `survey.responseCreated` and `survey.finished` for an open show, or a late one
 * for a show that just closed.
 */
export const receiveSurveyCallback = (message: {
  type: "survey.displayCreated" | "survey.responseCreated" | "survey.finished";
  id: string;
  responseId?: unknown;
}): void => {
  const responseId = typeof message.responseId === "string" ? message.responseId : undefined;
  const show = openShows.get(message.id) ?? closedShows.get(message.id);
  if (!show) return;
  if (message.type === "survey.displayCreated") show.onDisplayCreated();
  else if (message.type === "survey.responseCreated") show.onResponseCreated(responseId);
  else if (!show.isFinished) {
    show.isFinished = true;
    show.onFinished(responseId);
  }
};

const rememberClosedShow = (id: string, show: TOpenShow): void => {
  closedShows.set(id, show);
  if (closedShows.size > MAX_CLOSED_SHOWS) {
    const [oldestId] = closedShows.keys();
    closedShows.delete(oldestId);
  }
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
  if (message.type === "survey.closed") rememberClosedShow(message.id, show);
  if (message.type === "survey.failed") {
    Logger.getInstance().warn(
      `Survey "${show.surveyId}" could not be shown: ${typeof message.reason === "string" ? message.reason : "unknown reason"}`
    );
  }
  closeSurvey(show.surveyId);
};

/** Logout or a user switch: a late callback for a closed show must not count for the next user. */
export const forgetClosedShows = (): void => {
  closedShows.clear();
};

export const hasOpenShows = (): boolean => openShows.size > 0;

/** Tells the shell to take every open survey off the screen. */
export const closeOpenShows = (): void => {
  for (const id of openShows.keys()) sendToShell({ type: "survey.close", id });
  openShows.clear();
};

/** `setAppearance` while a survey is open switches it in place. */
export const updateOpenSurveyAppearance = (appearance: string): void => {
  for (const id of openShows.keys()) sendToShell({ type: "survey.update", id, appearance });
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
