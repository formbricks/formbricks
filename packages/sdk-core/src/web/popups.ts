import {
  type TCreativePage,
  type TPopupPayload,
  type TPopupView,
  resolvePopups,
} from "@formbricks/creatives";
import { isDebugEnabled } from "@/bridge/host";
import { type TTimerId, startTimer } from "@/bridge/timers";
import { ApiClient } from "@/lib/common/api";
import { Config } from "@/lib/common/config";
import { Logger } from "@/lib/common/logger";
import { getIsSetup } from "@/lib/common/status";
import { TimeoutStack } from "@/lib/common/timeout-stack";
import { getSurveyExclusionReason } from "@/lib/common/utils";
import {
  getIsSurveyRunning,
  receiveSurveyEnd,
  resolveDisplayLanguage,
  setIsSurveyRunning,
  showSurveyInPopup,
} from "@/lib/survey/widget";
import { getActiveState } from "@/lib/workspace/active-state";
import type { TTargetingSurvey, TWorkspaceStateSurvey } from "@/types/config";
import { countClick, countImpressions } from "@/web/creative-events";
import { isDismissed, rememberDismissed } from "@/web/dismissed-creatives";
import { sendWebMessage } from "@/web/host";

/**
 * Pop-ups that open on their own (spec 8.1, 8.3, 8.4). `reconcilePopups` runs wherever the other creatives
 * are reconciled; it decides with `resolvePopups` and the held survey's Display options, cooldown and
 * segment which Pop-up may open on this page view, runs its delay (fetching its survey meanwhile), and
 * shows it if the survey slot is free when the delay ends. One thing at a time: an open Pop-up holds the
 * same slot as a survey (`isSurveyRunning`), with or without a survey. The web shell draws it
 * (`popup.show`) and reports back its showing, its Button and its close.
 */

/** A Pop-up waiting out its delay on one page view. */
interface TPendingPopup {
  view: TPopupView;
  page: string | null;
  timerId: TTimerId;
}

/** The Pop-up on the page. `showId` is its survey's show, `null` without a survey. */
interface TOpenPopup {
  view: TPopupView;
  showId: string | null;
  isShown: boolean;
}

let pending: TPendingPopup | null = null;
let open: TOpenPopup | null = null;
/**
 * The Pop-ups that had their turn on this page view: scheduled, skipped for a newer one, or skipped
 * because the slot was taken. None starts again before the next page view (or, for one shown on an
 * action, that action firing again).
 */
const tried = new Set<string>();
let triedPage: string | null = null;

const isPendingAlive = (): boolean =>
  !!pending &&
  TimeoutStack.getInstance()
    .getTimeouts()
    .some(({ timeoutId }) => timeoutId === pending?.timerId);

const cancelPending = (): void => {
  if (pending) TimeoutStack.getInstance().remove(pending.timerId);
  pending = null;
};

const findSurvey = (surveyId: string): TTargetingSurvey | undefined => {
  const config = Config.getInstance().peek();
  return config ? getActiveState(config).data.surveys.find(({ id }) => id === surveyId) : undefined;
};

/**
 * A Pop-up `resolvePopups` let through that may also open for this visitor: one without a survey that
 * was not closed in this visit, or one whose held survey's Display options, cooldown and segment allow a
 * display. The survey's triggers, Show when, share of visitors and delay never apply.
 */
const isEligible = (view: TPopupView): boolean => {
  if (!view.survey) return !isDismissed(view.id);
  const config = Config.getInstance().peek();
  const survey = findSurvey(view.survey.surveyId);
  return (
    !!config && !!survey && getSurveyExclusionReason(survey, getActiveState(config), config.user) === null
  );
};

/**
 * Takes the Pop-up off: frees the slot and ends its survey's show (the partial response stays saved).
 * `tellShell` is false when the shell closed it and already took it off.
 */
const endPopup = (tellShell: boolean): TOpenPopup | null => {
  const closed = open;
  if (!closed) return null;
  open = null;
  if (tellShell) sendWebMessage({ type: "popup.close" });
  if (closed.showId) receiveSurveyEnd({ type: "survey.closed", id: closed.showId });
  setIsSurveyRunning(false);
  return closed;
};

/** Closes the open Pop-up, if any: a creative's press, logout, a user switch, a forced setup. */
export const closePopup = (): void => {
  endPopup(true);
};

/** The delay ended and the held survey (if any) is here: shows the Pop-up, unless the slot is taken. */
const showPopup = (
  view: TPopupView,
  survey: TTargetingSurvey | undefined,
  full: TWorkspaceStateSurvey | null
): void => {
  const logger = Logger.getInstance();
  // Skipped, not queued: a survey or another Pop-up is open (or a survey waits out its own delay).
  if (getIsSurveyRunning() || open) {
    logger.debug(`Pop-up "${view.id}" skipped: a survey or another Pop-up is open.`);
    return;
  }
  const config = Config.getInstance().peek();
  const languageCode = survey && config ? resolveDisplayLanguage(survey, config.user.data.language) : null;
  if (survey && (!full || !languageCode)) return;

  setIsSurveyRunning(true);
  const shown: TOpenPopup = { view, showId: null, isShown: false };
  open = shown;
  try {
    if (!survey || !full || !languageCode) {
      sendWebMessage({ type: "popup.show", view, survey: null });
      return;
    }
    let isClicked = false;
    showSurveyInPopup(survey, full, languageCode, {
      creativeId: view.id,
      send: (id, props) => {
        shown.showId = id;
        sendWebMessage({ type: "popup.show", view, survey: { id, props } });
        return true;
      },
      // The first answers sent are the Pop-up's Click, once per showing (a Welcome card's Start is not).
      onResponseCreated: () => {
        if (isClicked) return;
        isClicked = true;
        countClick(view.id);
      },
      // An ending card stays until the visitor closes the Pop-up; without one nothing is left to show.
      onFinished: () => {
        if (open === shown && full.endings.length === 0) closePopup();
      },
    });
  } catch {
    // Its props could not be built: the slot is freed rather than held by a Pop-up that never shows.
    logger.error(`Pop-up "${view.id}" could not be shown.`);
    if (open === shown) closePopup();
  }
};

/**
 * Runs the Pop-up's delay in the TimeoutStack, fetching its survey meanwhile (ADR 0101). A failed fetch
 * skips it: nothing opens, nothing is counted, nothing retries before the next page view.
 */
const schedulePopup = (view: TPopupView, payload: TPopupPayload, page: string | null): void => {
  const config = Config.getInstance().peek();
  const survey = view.survey ? findSurvey(view.survey.surveyId) : undefined;
  if (view.survey && !survey) return;
  // From `/environment` a survey is complete already; Pop-ups only come with a Targeting list.
  let full: TWorkspaceStateSurvey | null =
    survey && !config?.targeting ? (survey as TWorkspaceStateSurvey) : null;
  let hasDelayEnded = false;

  const isMine = (): boolean => pending?.timerId === timerId && isPendingAlive();
  const showWhenReady = (): void => {
    if (!hasDelayEnded || (survey && !full) || !isMine()) return;
    cancelPending();
    showPopup(view, survey, full);
  };

  const timerId = startTimer(() => {
    hasDelayEnded = true;
    showWhenReady();
  }, payload.delaySeconds * 1000);
  TimeoutStack.getInstance().add(`popup:${view.id}`, timerId);
  pending = { view, page, timerId };
  if (payload.delaySeconds > 0) sendWebMessage({ type: "popup.prepare", view });

  if (survey && !full && config) {
    void new ApiClient({ appUrl: config.appUrl, workspaceId: config.workspaceId, isDebug: isDebugEnabled() })
      .getSurvey(survey.id)
      .then((fetched) => {
        if (!isMine()) return;
        if (!fetched.ok) {
          Logger.getInstance().error(
            `Pop-up "${view.id}": its survey could not be fetched (${String(fetched.error)}). Skipping.`
          );
          cancelPending();
          return;
        }
        full = fetched.data;
        showWhenReady();
      });
  }
};

export interface TReconcilePopupsInput {
  popups: readonly TPopupPayload[];
  surveys: readonly TTargetingSurvey[];
  page: TCreativePage;
  getShareRoll: (popupId: string) => number;
  /** This page view, as Impressions count it (host + path). */
  countedPage: string | null;
}

/**
 * Decides on this page view's Pop-ups. A new page view, or a waiting Pop-up whose conditions no longer
 * match, calls its delay off; the newest Pop-up that may open and had no turn yet on this page view then
 * starts its delay, and the others are skipped, not queued. An open Pop-up stays, across route changes
 * too, until the visitor closes it. Returns the next schedule boundary, as `resolvePopups` does.
 */
export const reconcilePopups = ({
  popups,
  surveys,
  page,
  getShareRoll,
  countedPage,
}: TReconcilePopupsInput): number | null => {
  if (countedPage !== triedPage) {
    triedPage = countedPage;
    tried.clear();
  }
  if (pending && !isPendingAlive()) pending = null;

  const { popups: views, nextChangeAt } = resolvePopups({ popups, surveys, page, getShareRoll });
  // Opened only from a state setup has checked: unlike a banner, a Pop-up never shows from the cache.
  if (!getIsSetup()) return nextChangeAt;
  const candidates = views.filter(isEligible);
  const waiting = pending;
  if (waiting && (waiting.page !== countedPage || !candidates.some(({ id }) => id === waiting.view.id))) {
    cancelPending();
  }

  const fresh = candidates.filter(({ id }) => !tried.has(id));
  for (const { id } of fresh) tried.add(id);
  const newest = fresh.at(0);
  const payload = newest && popups.find(({ id }) => id === newest.id);
  if (!open && !pending && newest && payload) schedulePopup(newest, payload, countedPage);
  return nextChangeAt;
};

/** An action fired: the Pop-ups it shows get another turn on this page view. */
export const retryPopupsOnAction = (popups: readonly TPopupPayload[], actionName: string): void => {
  for (const popup of popups) if (popup.triggers.includes(actionName)) tried.delete(popup.id);
};

/** The Pop-up on the page, for this page view's Impressions. */
export const getShownPopupId = (): string | null => (open?.isShown ? open.view.id : null);

/** `popup.shown`: the shell drew it. Its Impression counts now, and on every later page view it stays. */
export const handlePopupShown = (id: string): void => {
  if (open?.view.id !== id) return;
  open.isShown = true;
  countImpressions([id]);
};

/** `popup.closed`: the visitor closed it. Without a survey it stays closed for the visit. */
export const handlePopupClosed = (id: string): void => {
  if (open?.view.id !== id) return;
  const closed = endPopup(false);
  if (closed?.isShown && !closed.view.survey) rememberDismissed(id);
};

/**
 * `popup.click`: the Button was pressed. The Pop-up closes, counts as closed for the visit and frees the
 * slot before its Destination opens; returns it so the caller opens that, as for a banner's button.
 */
export const takeClickedPopup = (id: string): TPopupView | null => {
  if (open?.view.id !== id) return null;
  const { view } = open;
  endPopup(true);
  rememberDismissed(id);
  return view;
};

/** Takes the Pop-up off and forgets this page view, for when the SDK takes its creatives off the page. */
export const removePopups = (): void => {
  closePopup();
  cancelPending();
  tried.clear();
  triedPage = null;
};
