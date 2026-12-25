import {
  type TCreativePage,
  type TPopupPayload,
  type TPopupView,
  getPopupView,
  matchLanguage,
  resolvePopups,
} from "@formbricks/creatives";
import { errorName } from "@formbricks/types/error-handlers";
import { type TTimerId } from "@/bridge/timers";
import type { TSurveyProps } from "@/bridge/types";
import { Config } from "@/lib/common/config";
import { emitDebugPopupEvent } from "@/lib/common/debug";
import { Logger } from "@/lib/common/logger";
import { getIsSetup } from "@/lib/common/status";
import { TimeoutStack } from "@/lib/common/timeout-stack";
import { getSurveyExclusionReason } from "@/lib/common/utils";
import { isClosedShow, isScheduled, startShow, waitAndFetch } from "@/lib/survey/show";
import {
  closeSurvey,
  getIsSurveyRunning,
  receiveSurveyEnd,
  resolveDisplayLanguage,
  setIsSurveyRunning,
} from "@/lib/survey/widget";
import { getActiveState } from "@/lib/workspace/active-state";
import type { TTargetingSurvey, TWorkspaceStateSurvey } from "@/types/config";
import type { TDebugPopupEvent } from "@/types/debug";
import { countClick, countImpressions } from "@/web/creative-events";
import { isDismissed, rememberDismissed } from "@/web/dismissed-creatives";
import { getShownLanguage } from "@/web/finish-later";
import { sendWebMessage } from "@/web/host";
import { rememberClosed } from "@/web/show-unfinished";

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
  /** Its first answers were sent: the Click of this showing is counted. */
  isClicked: boolean;
  /** Its survey has an ending card, which stays until the visitor closes the Pop-up. */
  hasEnding: boolean;
  /** A creative's press opened it: what counts that press, once the shell drew the Pop-up. */
  onShown?: () => void;
}

/** A Pop-up a creative's press opened, while its survey is fetched. */
interface TClickedPopup {
  view: TPopupView;
  timerId: TTimerId;
}

let pending: TPendingPopup | null = null;
let clicked: TClickedPopup | null = null;
let open: TOpenPopup | null = null;
/**
 * Pop-ups taken off before their survey's first answers were saved, by show: those answers still count
 * their Click when they arrive. Only the last few are kept.
 */
const closedUnclicked = new Map<string, TOpenPopup>();
/** The Pop-up whose survey's show is being handed out right now (`sendPopupSurveyShow`). */
let opening: TOpenPopup | null = null;
/**
 * The Pop-ups that had their turn on this page view: scheduled, skipped for a newer one, or skipped
 * because the slot was taken. None starts again before the next page view (or, for one shown on an
 * action, that action firing again).
 */
const tried = new Set<string>();
let triedPage: string | null = null;

const isPendingAlive = (): boolean => !!pending && isScheduled(pending.timerId);

const cancelPending = (): void => {
  if (pending) TimeoutStack.getInstance().remove(pending.timerId);
  pending = null;
};

/** Debug mode only: what became of a Pop-up, for the debug panel. */
const debugPopup = (
  popupId: string,
  outcome: TDebugPopupEvent["outcome"],
  exclusion?: TDebugPopupEvent["exclusion"]
): void => emitDebugPopupEvent({ popupId, outcome, exclusion });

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
  if (!view.survey) {
    const isClosed = isDismissed(view.id);
    if (isClosed) debugPopup(view.id, "dismissed");
    return !isClosed;
  }
  const config = Config.getInstance().peek();
  const survey = findSurvey(view.survey.surveyId);
  const exclusion = config && survey && getSurveyExclusionReason(survey, getActiveState(config), config.user);
  // Debug mode: its survey's Display options, cooldown or segment keep it away.
  if (exclusion) debugPopup(view.id, "excluded", exclusion);
  return !!config && !!survey && !exclusion;
};

/**
 * Takes the Pop-up off: frees the slot and ends its survey's show (the partial response stays saved).
 * `tellShell` is false when the shell closed it and already took it off.
 */
const endPopup = (tellShell: boolean): TOpenPopup | null => {
  const closed = open;
  if (!closed) return null;
  open = null;
  if (closed.showId && !closed.isClicked) {
    closedUnclicked.set(closed.showId, closed);
    if (closedUnclicked.size > 5) closedUnclicked.delete(closedUnclicked.keys().next().value!);
  }
  if (tellShell) sendWebMessage({ type: "popup.close" });
  if (closed.showId) receiveSurveyEnd({ type: "survey.closed", id: closed.showId });
  setIsSurveyRunning(false);
  return closed;
};

/**
 * Closes the open Pop-up, if any, and calls off one a press is opening: a creative's press, logout, a user
 * switch, a forced setup.
 */
export const closePopup = (): void => {
  if (clicked) {
    TimeoutStack.getInstance().remove(clicked.timerId);
    clicked = null;
    setIsSurveyRunning(false);
  }
  endPopup(true);
};

/**
 * The Pop-up's view in its survey's `language` (one of its codes, or `"default"`), so its own texts and
 * the survey show in one; `null` when it holds no survey or lacks that language.
 */
const inSurveyLanguage = (view: TPopupView, language: string): TPopupView | null => {
  const config = Config.getInstance().peek();
  if (!view.survey || !config) return null;
  const code =
    language === "default"
      ? findSurvey(view.survey.surveyId)?.languages.find((entry) => entry.default)?.language.code
      : language;
  const payload = getActiveState(config).data.popups?.find((popup) => popup.id === view.id);
  if (!code || !payload || matchLanguage(payload.languageMatch, code) === null) return null;
  return getPopupView(payload, { explicit: code, browser: [] });
};

/**
 * The delay ended and the held survey (if any) is here: shows the Pop-up, unless the slot is taken.
 * `onShown` is set for one a creative's press opened, which holds the slot already.
 */
const showPopup = (
  ownView: TPopupView,
  survey: TTargetingSurvey | undefined,
  heldSurvey: TWorkspaceStateSurvey | null,
  onShown?: () => void
): void => {
  const logger = Logger.getInstance();
  // Skipped, not queued: a survey or another Pop-up is open (or a survey waits out its own delay).
  if (!onShown && getIsSurveyRunning()) {
    logger.debug(`Pop-up "${ownView.id}" skipped: the survey slot is taken.`);
    debugPopup(ownView.id, "slotTaken");
    return;
  }
  const config = Config.getInstance().get();
  const languageCode = survey ? resolveDisplayLanguage(survey, config.user.data.language) : null;
  if (survey && (!heldSurvey || !languageCode)) {
    setIsSurveyRunning(false);
    return;
  }
  // With a survey inside, the survey's language decides (the editor hides the Pop-up's own setting).
  const shownLanguage =
    heldSurvey && languageCode ? getShownLanguage(heldSurvey, languageCode) : languageCode;
  const view = shownLanguage ? (inSurveyLanguage(ownView, shownLanguage) ?? ownView) : ownView;

  setIsSurveyRunning(true);
  const shown: TOpenPopup = {
    view,
    showId: null,
    isShown: false,
    isClicked: false,
    hasEnding: (heldSurvey?.endings.length ?? 0) > 0,
    onShown,
  };
  open = shown;
  if (!survey || !heldSurvey || !languageCode) {
    sendWebMessage({ type: "popup.show", view, survey: null });
    return;
  }
  // Its survey's show goes out as any survey's, then `sendPopupSurveyShow` sends it in `popup.show`.
  opening = shown;
  try {
    startShow(survey, heldSurvey, languageCode);
  } catch (error) {
    // Its props could not be built: the slot is freed rather than held by a Pop-up that never shows.
    logger.error(`Pop-up "${view.id}" could not be shown (${errorName(error)}).`);
    if (open === shown) closePopup();
  } finally {
    opening = null;
  }
};

/** The extension hook every survey show passes: the survey of the Pop-up opening now goes in `popup.show`. */
export const sendPopupSurveyShow = (id: string, props: TSurveyProps): true | undefined => {
  const shown = opening;
  if (!shown) return undefined;
  shown.showId = id;
  sendWebMessage({ type: "popup.show", view: shown.view, survey: { id, props } });
  return true;
};

/** The Pop-up whose survey is being shown: its Display and response record the Pop-up (ADR 0008). */
export const getOpeningPopupId = (): string | undefined => opening?.view.id;

/**
 * Its survey's answers, as SDK Core received them: the first answers sent are the Pop-up's Click, once per
 * showing (a Welcome card's Start is not), also when they were saved after the Pop-up closed, and a survey
 * without an ending card closes it when it finishes. A continued response is not created again, so its first
 * save stands for it.
 */
export const watchPopupSurvey = (type: unknown, showId: string): void => {
  // A closed one only while its show may still report back: a logout or user switch forgot it.
  const closed = isClosedShow(showId) ? closedUnclicked.get(showId) : undefined;
  const shown = open?.showId === showId ? open : closed;
  if (!shown) return;
  const isSave = type === "survey.responseCreated" || type === "survey.responseSaved";
  if (isSave && !shown.isClicked) {
    shown.isClicked = true;
    countClick(shown.view.id);
  }
  if (type === "survey.finished" && !shown.hasEnding && shown === open) closePopup();
};

/**
 * Runs the Pop-up's delay in the TimeoutStack, fetching its survey meanwhile (ADR 0101). A failed fetch
 * skips it: nothing opens, nothing is counted, nothing retries before the next page view.
 */
const schedulePopup = (view: TPopupView, payload: TPopupPayload, page: string | null): void => {
  const survey = view.survey ? findSurvey(view.survey.surveyId) : undefined;
  if (view.survey && !survey) return;
  const timerId = waitAndFetch(survey ?? null, payload.delaySeconds * 1000, view.id, {
    // The view as it is now (a language change updates it), and only while it may still open: a survey
    // shown during the delay can have started a cooldown.
    onReady: (heldSurvey) => {
      const waiting = pending;
      if (waiting?.timerId !== timerId) return;
      cancelPending();
      if (isEligible(waiting.view)) showPopup(waiting.view, survey, heldSurvey);
    },
    onFetchFailed: (error) => {
      Logger.getInstance().error(`Pop-up "${view.id}": survey fetch failed (${String(error)}).`);
      debugPopup(view.id, "fetchFailed");
      if (pending?.timerId === timerId) pending = null;
    },
  });
  pending = { view, page, timerId };
  if (payload.delaySeconds > 0) sendWebMessage({ type: "popup.prepare", view });
};

/**
 * A creative's press opens this Pop-up (spec 8.2, ADR 0006): the click wins. Whatever is open closes and
 * whatever waits out its delay is called off, then it opens at once, holding the slot while its survey
 * is fetched. Its Show on, Show when, share of visitors, delay and "closed in this visit" don't apply, nor
 * its survey's Display options, cooldown and segment. A failed fetch frees the slot and opens nothing.
 * Pressed while it is open (or opening) already, nothing happens, and the press isn't counted. `onShown`
 * counts the press once the shell drew it.
 */
export const openPopupForCreative = (view: TPopupView, onShown: () => void): void => {
  if (open?.view.id === view.id || (clicked?.view.id === view.id && isScheduled(clicked.timerId))) return;
  const survey = view.survey ? findSurvey(view.survey.surveyId) : undefined;
  if (view.survey && !survey) return;
  closeSurvey();
  cancelPending();
  setIsSurveyRunning(true);
  const timerId = waitAndFetch(survey ?? null, 0, view.id, {
    onReady: (heldSurvey) => {
      if (clicked?.timerId !== timerId) return;
      TimeoutStack.getInstance().remove(timerId);
      clicked = null;
      showPopup(view, survey, heldSurvey, onShown);
    },
    onFetchFailed: (error) => {
      Logger.getInstance().error(`Pop-up "${view.id}": survey fetch failed (${String(error)}).`);
      if (clicked?.timerId !== timerId) return;
      clicked = null;
      setIsSurveyRunning(false);
    },
  });
  clicked = { view, timerId };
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

  const { popups: views, nextChangeAt } = resolvePopups({
    popups,
    surveys,
    page,
    getShareRoll,
    onSkip: debugPopup,
  });
  // Opened only from a state setup has checked: unlike a banner, a Pop-up never shows from the cache.
  if (!getIsSetup()) return nextChangeAt;
  const candidates = views.filter(isEligible);
  const waiting = pending;
  const stillWaiting = candidates.find(({ id }) => id === waiting?.view.id);
  // Still matching on the same page view: it keeps its delay, in the language the visitor has now.
  if (waiting && stillWaiting && waiting.page === countedPage) waiting.view = stillWaiting;
  else cancelPending();

  const fresh = candidates.filter(({ id }) => !tried.has(id));
  for (const { id } of fresh) tried.add(id);
  const newest = fresh.at(0);
  const payload = newest && popups.find(({ id }) => id === newest.id);
  if (!open && !pending && newest && payload) schedulePopup(newest, payload, countedPage);
  for (const { id } of fresh.slice(1)) debugPopup(id, "anotherPopup");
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
  debugPopup(id, "shown");
  open.isShown = true;
  countImpressions([id]);
  open.onShown?.();
};

/** Before the Pop-up ends, which works out anew which surveys can show. */
const rememberClosedSurvey = ({ isShown, view }: TOpenPopup): void => {
  if (isShown && view.survey) rememberClosed(view.survey.surveyId);
};

/**
 * `popup.closed`: the visitor closed it. Without a survey, or with one left unfinished (Finish later), it stays
 * closed for the visit.
 */
export const handlePopupClosed = (id: string): void => {
  if (open?.view.id !== id) return;
  rememberClosedSurvey(open);
  const closed = endPopup(false);
  if (closed?.isShown && !closed.view.survey) rememberDismissed(id);
};

/**
 * `popup.language`: the survey inside switched to `language` (one of its codes, or `"default"`). The
 * Pop-up's own texts follow when the Pop-up has that language, so the dialog never shows two; otherwise
 * they stay as they are.
 */
export const handlePopupLanguage = (id: string, language: string): void => {
  const shown = open;
  if (shown?.view.id !== id) return;
  const view = inSurveyLanguage(shown.view, language);
  if (!view || view.language === shown.view.language) return;
  shown.view = view;
  sendWebMessage({ type: "popup.update", view });
};

/** The open Pop-up, when it is the one `id` names. */
export const getOpenPopup = (id: string): TPopupView | null => (open?.view.id === id ? open.view : null);

/** The survey the open Pop-up holds: a creative's press for it opens it in the website survey card. */
export const getOpenPopupSurveyId = (): string | undefined => open?.view.survey?.surveyId;

/**
 * Its Button opened its Destination: the Pop-up closes, counts as closed for the visit and frees the slot
 * before the Destination's survey opens.
 */
export const closeClickedPopup = (id: string): void => {
  if (open?.view.id !== id) return;
  rememberClosedSurvey(open);
  endPopup(true);
  rememberDismissed(id);
};

/**
 * Logout or a user switch: the Pop-up waiting out its delay was called off for the user who left
 * (`closeSurvey`), so this page view's turns are forgotten and the next decision may start it for whoever
 * comes next. A creative's press keeps them: what it called off stays off.
 */
export const forgetPopupTurns = (): void => {
  cancelPending();
  tried.clear();
};

/** Takes the Pop-up off and forgets this page view, for when the SDK takes its creatives off the page. */
export const removePopups = (): void => {
  closePopup();
  forgetPopupTurns();
  triedPage = null;
};
