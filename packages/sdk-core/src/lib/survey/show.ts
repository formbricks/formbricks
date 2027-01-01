import { isDebugEnabled, sendToShell } from "@/bridge/host";
import { type TTimerId, startTimer } from "@/bridge/timers";
import { type TSurveyProps } from "@/bridge/types";
import { ApiClient } from "@/lib/common/api";
import { getAppearance } from "@/lib/common/appearance";
import { Config } from "@/lib/common/config";
import { emitDebugSurveyEvent } from "@/lib/common/debug";
import { FORMBRICKS_EVENTS, emitFormbricksEvent } from "@/lib/common/events";
import { getExtensions } from "@/lib/common/extensions";
import { TimeoutStack } from "@/lib/common/timeout-stack";
import { filterSurveys, getCustomCss, getStyling } from "@/lib/common/utils";
import { buildDisplayHiddenFields } from "@/lib/survey/embedded-data";
import { UpdateQueue } from "@/lib/user/update-queue";
import { getActiveState } from "@/lib/workspace/active-state";
import { type TTargetingSurvey, type TUserState, type TWorkspaceStateSurvey } from "@/types/config";
import type { TDebugFetchError } from "@/types/debug";
import { type TTrackProperties } from "@/types/survey";

/**
 * Putting a survey on screen, split from `widget.ts`, which decides whether and when one shows: waiting
 * out its delay with its fetch, handing it to the shell, and the shows the shell has not ended yet with
 * their callbacks. The web build shows a Pop-up's survey through the same path (extension hooks).
 */

// The surveys currently on screen, so each "formbricks_survey_closed" can name its own. Normally
// one, since `isSurveyRunning` is held for as long as a survey is up (ENG-2849). Ids are added when the
// survey is handed to the shell — after the delay, after every skip check — so a survey that was never
// shown never reports a close.
export const openSurveyIds = new Set<string>();

/** Each `survey.show` the shell has not ended yet: show id → the survey and its callbacks. */
interface TOpenShow {
  surveyId: string;
  onDisplayCreated: () => void;
  onResponseCreated: (responseId?: string) => void;
  onFinished: (responseId?: string) => void;
  /** Set once `survey.finished` arrived, so a show finishes at most once. */
  isFinished?: boolean;
}
export const openShows = new Map<string, TOpenShow>();
/**
 * Shows the shell ended with `survey.closed`, most recent last. The callbacks are not ends: the renderer
 * reports what the server saved once the save returns, which can be after the respondent (or the ending
 * card) closed the survey. A late callback for one of these still counts (ENG-8211), and a late
 * `finished` only once. Forgotten when the user leaves, so it can't write into the next user's state.
 */
const closedShows = new Map<string, TOpenShow>();
const MAX_CLOSED_SHOWS = 10;
let nextShowId = 0;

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

/** What `waitAndFetch` calls back with. */
export interface TWaitAndFetchCallbacks {
  /** The delay ended and the full survey is here; `null` only for a wait without a survey. */
  onReady: (fullSurvey: TWorkspaceStateSurvey | null) => void;
  /** The fetch failed; the wait is already off the TimeoutStack. */
  onFetchFailed: (error: TDebugFetchError) => void;
  /** Called off (by a page change, logout, a press) while the fetch was out. */
  onCalledOff?: () => void;
}

/**
 * Waits out a delay in the TimeoutStack under `event`, and fetches the survey meanwhile when it comes from
 * a Targeting list (ADR 0101); one from `/environment` is complete already, and a Pop-up without a survey
 * only waits. `onReady` runs once both are done and the wait is still on the stack. Returns the wait's
 * timer, which is its stack entry.
 */
export const waitAndFetch = (
  survey: TTargetingSurvey | null,
  delayMs: number,
  event: string,
  { onReady, onFetchFailed, onCalledOff }: TWaitAndFetchCallbacks
): TTimerId => {
  const config = Config.getInstance().get();
  const timeoutStack = TimeoutStack.getInstance();
  const needsFetch = !!survey && !!config.targeting;
  let fullSurvey = needsFetch ? null : (survey as TWorkspaceStateSurvey | null);
  let hasDelayEnded = false;
  // A wait called off never ends (its timer is cancelled), and a fetch checks it was not called off.
  const readyIfDone = (): void => {
    if (hasDelayEnded && (fullSurvey || !needsFetch)) onReady(fullSurvey);
  };

  const timeoutId = startTimer(() => {
    hasDelayEnded = true;
    readyIfDone();
  }, delayMs);
  timeoutStack.add(event, timeoutId);

  if (survey && needsFetch) {
    const { appUrl, workspaceId } = config;
    const fetching = new ApiClient({ appUrl, workspaceId, isDebug: isDebugEnabled() }).getSurvey(survey.id);
    void (getExtensions().onSurveyFetch?.(survey.id, fetching) ?? fetching).then((fetched) => {
      // Called off while the fetch was out: the entry left the stack, and whoever called it off
      // released what it held.
      if (!isScheduled(timeoutId)) {
        onCalledOff?.();
        return;
      }
      if (!fetched.ok) {
        timeoutStack.remove(timeoutId);
        onFetchFailed(fetched.error);
        return;
      }
      fullSurvey = fetched.data;
      readyIfDone();
    });
  }
  return timeoutId;
};

/** Whether a wait `waitAndFetch` started is still on the TimeoutStack: not called off, not spent. */
export const isScheduled = (timeoutId: TTimerId): boolean =>
  TimeoutStack.getInstance()
    .getTimeouts()
    .some((timeout) => timeout.timeoutId === timeoutId);

/**
 * Puts a survey on screen now: builds its props, records it as open and hands it to the shell. Every
 * check is done by the caller. Throws when the shell didn't take it, so the caller clears the flag.
 */
export const startShow = (
  survey: TTargetingSurvey,
  fullSurvey: TWorkspaceStateSurvey,
  languageCode: string,
  {
    action,
    hiddenFieldsObject,
  }: { action?: string; hiddenFieldsObject?: TTrackProperties["hiddenFields"] } = {}
): void => {
  const config = Config.getInstance();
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
  // The build's own props. Web: the action, the visit, reCAPTCHA, page font, the creative that opened it or the
  // Pop-up that holds it. Mobile: what Finish later needs.
  const props = getExtensions().extendSurveyProps?.(sharedProps, fullSurvey, action) ?? sharedProps;

  // After the props are built, so a survey whose props can't be built reports neither event.
  openSurveyIds.add(survey.id);

  // Paired with "formbricks_survey_closed" off the same set, so a host counting opens against closes
  // cannot drift (a show the shell refuses closes too). Not gated on the display POST: what was
  // persisted is the dashboard's Displays count; this event is what the respondent saw.
  emitFormbricksEvent(FORMBRICKS_EVENTS.surveyShown, { surveyId: survey.id });
  const isUnfinished = getExtensions().getUnfinishedState?.(survey.id) === "unfinished";
  emitDebugSurveyEvent({
    surveyId: survey.id,
    action,
    stage: "trigger",
    outcome: "shown",
    ...(isUnfinished && { isUnfinished }),
  });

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

  showSurvey(props, {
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
      getExtensions().onResponseCreated?.(survey.id, props, responseId);
      recordResponse();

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
      getExtensions().onResponseFinished?.(survey.id, responseId);
      recordResponse();

      // Survey completion flips "have completed X" (and clears "have not completed X") segments.
      refreshSegmentsAfterInteraction(config.get().user.data.userId, survey, "onFinished");

      emitFormbricksEvent(FORMBRICKS_EVENTS.responseSubmitted, {
        surveyId: survey.id,
        responseId,
        finished: true,
      });
    },
  });
};

/**
 * Hands the survey to the shell: in `survey.show`, unless the web build sends it its own way (inside a
 * Pop-up). Throws when the shell didn't take it, so the caller clears the flag.
 */
const showSurvey = (props: TSurveyProps, show: TOpenShow): void => {
  nextShowId += 1;
  const id = `survey-${nextShowId.toString()}`;
  openShows.set(id, show);
  if (getExtensions().sendSurveyShow?.(id, props) ?? sendToShell({ type: "survey.show", id, props })) return;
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

export const rememberClosedShow = (id: string, show: TOpenShow): void => {
  closedShows.set(id, show);
  if (closedShows.size > MAX_CLOSED_SHOWS) {
    const [oldestId] = closedShows.keys();
    closedShows.delete(oldestId);
  }
};

/** Logout or a user switch: a late callback for a closed show must not count for the next user. */
export const forgetClosedShows = (): void => {
  closedShows.clear();
};

/** Whether a show that ended may still report back: a logout or user switch forgets them all. */
export const isClosedShow = (id: string): boolean => closedShows.has(id);

/** The survey of a show that is open, or closed but may still report back. */
export const getShowSurveyId = (id: string): string | undefined =>
  (openShows.get(id) ?? closedShows.get(id))?.surveyId;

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
