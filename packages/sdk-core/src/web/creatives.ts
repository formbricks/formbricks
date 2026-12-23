import {
  type TCreativeView,
  type TDrawnCreativeView,
  type TPopupOpenerView,
  type TPopupView,
  type TVisitorLanguage,
  createShareRolls,
  getCountedPage,
  getPopupView,
  resolve,
  resolveClick,
  resolvePopupOpeners,
} from "@formbricks/creatives";
import { errorName } from "@formbricks/types/error-handlers";
import { getStartInfo } from "@/bridge/host";
import { type TTimerId, cancelTimer, startTimer } from "@/bridge/timers";
import { Config } from "@/lib/common/config";
import { Logger } from "@/lib/common/logger";
import { getIsSetup } from "@/lib/common/status";
import { TimeoutStack } from "@/lib/common/timeout-stack";
import { getOpenSurveyIds } from "@/lib/survey/show";
import { closeSurvey, renderWidget, setIsSurveyRunning } from "@/lib/survey/widget";
import { getActiveState } from "@/lib/workspace/active-state";
import type { TTargetingSurvey } from "@/types/config";
import { countClick, countImpressions, stopCountingCreatives } from "@/web/creative-events";
import { forgetDismissed, isDismissed, rememberDismissed } from "@/web/dismissed-creatives";
import { sendWebMessage } from "@/web/host";
import { WEB_STORAGE_KEYS } from "@/web/messages";
import { getPageFacts, readStored, writeStored } from "@/web/page";
import {
  closeClickedPopup,
  closePopup,
  getOpenPopup,
  getOpenPopupSurveyId,
  getShownPopupId,
  openPopupForCreative,
  reconcilePopups,
  removePopups,
  retryPopupsOnAction,
} from "@/web/popups";
import { getShowConditionsContext } from "@/web/visit";

/**
 * Creatives on the page (ENG-3994), moved from the old JS Core's `lib/creatives/creatives.ts`.
 * `reconcileCreatives` runs on every page view (`checkPageUrl`), on every tracked action, on a state
 * refresh, when the language changes and at the next schedule boundary, and decides with `resolve` what
 * the page shows from the cached state: no network and no survey bundle. The web shell draws what it is
 * sent (`creatives.show`), in its nonce and appearance, and reports presses and dismisses back.
 */

/**
 * A boundary timer never waits longer than this. Timers stop while a device sleeps, so a long one would
 * fire late after a wake-up; re-checking every minute keeps schedules exact to the minute anyway.
 */
const MAX_BOUNDARY_WAIT_MS = 60_000;

const { area: SHARE_AREA, key: SHARE_KEY } = WEB_STORAGE_KEYS.creativeShare;

/** What the shell was last told to show, so an unchanged page sends nothing and a press finds its view. */
let shownViews: TDrawnCreativeView[] = [];
let lastSent = "[]";
let boundaryTimer: TTimerId | null = null;
let getShareRoll: ((creativeId: string) => number) | null = null;
/**
 * What happened on this page view (host + path, as Impressions count it), kept in memory only: the
 * actions tracked, which show the creatives that show on them. The next page view, a single-page-app
 * route change included, starts over.
 */
const pageView = {
  page: null as string | null,
  firedActions: new Set<string>(),
};

/** The creative whose press opened a survey, by survey id, until that survey's `survey.show` goes out. */
const creativeOpeners = new Map<string, string>();
/** What can be pressed to open a survey or a link: a creative, or a Pop-up's Button. */
type TPressedView = TCreativeView | TPopupView;
/** Presses waiting for their survey's `survey.show`, by survey id. */
const pendingCreativeClicks = new Map<string, TPressedView>();
/** `survey.show` id → the creative whose press it is, until the shell says whether the survey showed. */
const pendingCreativeShows = new Map<string, TPressedView>();

const syncPageView = (): void => {
  const page = getCountedPage(getPageFacts().url);
  if (page === pageView.page) return;
  pageView.page = page;
  pageView.firedActions.clear();
};

/** A banner the visitor closed stays closed for the rest of the visit (`dismissed-creatives.ts`). */
const dismissBanner = (id: string): void => {
  rememberDismissed(id);
  reconcileCreatives();
};

/** The share rolls' storage, through the shell: `localStorage` under `formbricks-creative-share`. */
const shareStorage = {
  getItem: (): string | null => readStored(SHARE_KEY) ?? null,
  setItem: (_key: string, value: string): void => {
    writeStored(SHARE_AREA, SHARE_KEY, value);
  },
};

/** The visitor's language, as a survey's is chosen from, so a creative follows its survey. */
const getVisitorLanguage = (languageCode: string | undefined): TVisitorLanguage => ({
  explicit: languageCode,
  browser: [...(getStartInfo()?.preferredLanguages ?? [])],
});

const showCreatives = (views: TDrawnCreativeView[]): void => {
  shownViews = views;
  const json = JSON.stringify(views);
  if (json === lastSent) return;
  lastSent = json;
  sendWebMessage({ type: "creatives.show", views });
};

const scheduleNextChange = (nextChangeAt: number | null, now: number): void => {
  if (boundaryTimer !== null) cancelTimer(boundaryTimer);
  boundaryTimer = null;
  if (nextChangeAt === null) return;

  // Not gated on setup, so the cached creatives drawn before it keep their schedule while setup waits
  // for the refresh. Only a draw arms this timer, and `removeCreatives` clears it.
  boundaryTimer = startTimer(drawCreatives, Math.min(nextChangeAt - now, MAX_BOUNDARY_WAIT_MS));
};

/** Makes the page show what `resolve` decides from the cached state, set up or not. */
const drawCreatives = (): void => {
  try {
    const config = Config.getInstance().peek();
    if (!config) return;
    const { user } = config;
    const workspace = getActiveState(config);
    const now = Date.now() + (workspace.clockOffset ?? 0);
    getShareRoll ??= createShareRolls(shareStorage);

    syncPageView();

    const page = {
      now,
      firedActions: pageView.firedActions,
      showConditionsContext: getShowConditionsContext(),
      language: getVisitorLanguage(user.data.language),
    };
    const { creatives, nextChangeAt } = resolve({
      creatives: workspace.data.creatives ?? [],
      surveys: workspace.data.surveys,
      page,
      getShareRoll,
    });
    // Openers stack after the other creatives: neither list carries a creation time to merge them by.
    let openers: ReturnType<typeof resolvePopupOpeners>["openers"] = [];
    let nextOpenerChangeAt: number | null = null;
    try {
      ({ openers, nextChangeAt: nextOpenerChangeAt } = resolvePopupOpeners({
        openers: workspace.data.popupOpeners ?? [],
        popups: workspace.data.popups ?? [],
        surveys: workspace.data.surveys,
        page,
        getShareRoll,
      }));
    } catch (error) {
      // As with Pop-ups below: an opener that can't be decided on never takes the other creatives with it.
      Logger.getInstance().error(
        `Could not show Pop-up openers (${error instanceof Error ? error.name : "error"}).`
      );
    }
    showCreatives([...creatives, ...openers].filter(({ id }) => !isDismissed(id)));
    let nextPopupChangeAt: number | null = null;
    try {
      nextPopupChangeAt = reconcilePopups({
        popups: workspace.data.popups ?? [],
        surveys: workspace.data.surveys,
        page,
        getShareRoll,
        countedPage: pageView.page,
      });
    } catch (error) {
      // A Pop-up that can't be decided on must never take the banners and feedback buttons with it.
      Logger.getInstance().error(
        `Could not show Pop-ups (${error instanceof Error ? error.name : "error"}).`
      );
    }
    // With none shown too: a page view with no creatives still ends the last one, so coming back to
    // that page counts its creatives again. An open Pop-up counts on every page view it stays on.
    const popupId = getShownPopupId();
    countImpressions([...shownViews.map(({ id }) => id), ...(popupId ? [popupId] : [])]);
    const boundaries = [nextChangeAt, nextOpenerChangeAt, nextPopupChangeAt].filter(
      (time): time is number => time !== null
    );
    scheduleNextChange(boundaries.length > 0 ? Math.min(...boundaries) : null, now);
  } catch (error) {
    Logger.getInstance().error(`Could not show creatives: ${errorName(error)}`);
  }
};

export const reconcileCreatives = (): void => {
  if (getIsSetup()) drawCreatives();
};

/**
 * At SDK start, the cached state's creatives before setup waits for its refresh, expired or not: an In
 * page banner shows with the page instead of after the network. Setup reconciles again once the
 * refreshed state is in; a setup that fails takes them off again (`removeCreatives`).
 */
export const showCachedCreatives = drawCreatives;

/** An action was tracked on this page: shows the creatives that show on it. */
export const recordCreativeAction = (actionName: string): void => {
  syncPageView();
  pageView.firedActions.add(actionName);
  const config = Config.getInstance().peek();
  if (config) retryPopupsOnAction(getActiveState(config).data.popups ?? [], actionName);
  reconcileCreatives();
};

/** Takes every creative off the page and stops their schedule timer and counting. */
export const removeCreatives = (): void => {
  showCreatives([]);
  removePopups();
  forgetDismissed();
  pageView.firedActions.clear();
  scheduleNextChange(null, 0);
  stopCountingCreatives();
};

/** A press that opened the creative's (or the Pop-up Button's) Destination, a Pop-up included. */
const handleDestinationOpened = (view: TPressedView | TPopupOpenerView): void => {
  countClick(view.id);
  // A dismissible banner whose button opened its Destination has done its job for this visit (ENG-3576);
  // one that can't be dismissed stays, so a critical notice can't be clicked away.
  if (view.type === "banner" && view.dismissible) dismissBanner(view.id);
};

/**
 * The click path: opens the survey a creative was pressed for, right away. `close` is what
 * `resolveClick` says to close first (the surveys on screen, each reported as closed), and anything still
 * waiting out its delay is called off for good. The click wins over the survey's rules: no one-survey
 * guard, no segment, no show conditions, no delay and no auto-close.
 */
const openSurveyForCreative = async (
  survey: TTargetingSurvey,
  press: TPressedView,
  close: readonly string[]
): Promise<void> => {
  const timeoutStack = TimeoutStack.getInstance();
  // `remove` replaces the stack's array rather than changing it, so walking this one is safe.
  for (const { timeoutId, fired } of timeoutStack.getTimeouts()) {
    if (!fired) timeoutStack.remove(timeoutId);
  }
  if (close.length > 0) closeSurvey();
  setIsSurveyRunning(false);

  creativeOpeners.set(survey.id, press.id);
  // A press whose survey never shows leaves nothing behind, or a later ordinary show of that survey would
  // pass as this press: no show conditions, and a click counted for this creative.
  const forgetThisPress = (): void => {
    // A later press for the same survey, of this creative too, replaced both entries: they are its now.
    if (pendingCreativeClicks.get(survey.id) !== press) return;
    creativeOpeners.delete(survey.id);
    pendingCreativeClicks.delete(survey.id);
  };
  const isScheduled = await renderWidget(
    { ...survey, delay: 0 },
    undefined,
    undefined,
    { delay: 0, autoClose: null },
    forgetThisPress
  );
  if (!isScheduled) forgetThisPress();
};

/**
 * Opens what a creative, or a Pop-up's Button, opens: a tab, or a survey in the website survey card. The
 * click wins (ADR 0006): an open Pop-up closes first, whatever the press opens. Never the survey trigger.
 */
const openDestination = (view: TPressedView, closeFirst: () => void): void => {
  // The open Pop-up closes first (spec 8.2), so its own survey counts as not open: a press for it opens it
  // in the website survey card.
  const popupSurveyId = getOpenPopupSurveyId();
  const click = resolveClick(
    view,
    getOpenSurveyIds().filter((id) => id !== popupSurveyId)
  );
  if (click.kind === "none") return;

  if (click.kind === "openTab") {
    closeFirst();
    sendWebMessage({ type: "creative.openTab", url: click.url });
    handleDestinationOpened(view);
    return;
  }

  const config = Config.getInstance().peek();
  const survey =
    config && getActiveState(config).data.surveys.find(({ id: surveyId }) => surveyId === click.surveyId);
  if (!survey) {
    Logger.getInstance().debug(`Creative "${view.id}" opens survey "${click.surveyId}", which isn't loaded.`);
    return;
  }
  // Only a press that opens something closes the Pop-up.
  closeFirst();
  // A copy per press, so a press that is called off can tell its own entries from a later one's.
  const press = { ...view };
  pendingCreativeClicks.set(survey.id, press);
  void openSurveyForCreative(survey, press, click.close);
};

const isPopupOpener = (view: TDrawnCreativeView): view is TPopupOpenerView =>
  view.destination?.type === "popup";

/**
 * An opener's press opens its Pop-up, always (spec 8.2): its show rules never apply. It counts as the
 * opener's Click (and closes a dismissible banner for the visit) once the shell drew the Pop-up.
 */
const openPopupForOpener = (view: TPopupOpenerView): void => {
  const config = Config.getInstance().peek();
  const popup = config
    ? getActiveState(config).data.popups?.find(({ id }) => id === view.destination.popupId)
    : undefined;
  const popupView = popup && getPopupView(popup, getVisitorLanguage(config?.user.data.language));
  if (popupView) openPopupForCreative(popupView, () => handleDestinationOpened(view));
};

/** `creative.click`: what pressing the creative does. */
export const handleCreativeClick = (id: string): void => {
  const view = shownViews.find((shown) => shown.id === id);
  if (!view) return;
  if (isPopupOpener(view)) openPopupForOpener(view);
  // The click wins (ADR 0006): an open Pop-up closes first, whatever the press opens.
  else openDestination(view, closePopup);
};

/**
 * `popup.click`: the Pop-up's Button opens its Destination as a banner's button does, and the Pop-up
 * closes for the visit before it does.
 */
export const handlePopupClick = (id: string): void => {
  const view = getOpenPopup(id);
  if (view) openDestination(view, () => closeClickedPopup(id));
};

/** `creative.dismiss`: the visitor closed a banner. */
export const handleCreativeDismiss = (id: string): void => {
  dismissBanner(id);
};

/** The creative that opened `surveyId`, taken once, as its `survey.show` is built. */
export const takeCreativeOpener = (surveyId: string): string | undefined => {
  const creativeId = creativeOpeners.get(surveyId);
  creativeOpeners.delete(surveyId);
  return creativeId;
};

/** A creative opened this survey and it has not shown yet: its show conditions don't apply. */
export const isOpenedByCreative = (surveyId: string): boolean => creativeOpeners.has(surveyId);

/** A `survey.show` went out; a creative's press is counted once the shell says the survey showed. */
export const watchCreativeShow = (showId: string, surveyId: string): void => {
  const view = pendingCreativeClicks.get(surveyId);
  if (!view) return;
  pendingCreativeClicks.delete(surveyId);
  pendingCreativeShows.set(showId, view);
};

/**
 * The shell's answer about a show: a survey that failed to open (its renderer did not load, say) leaves
 * the creative as it was, uncounted, so the visitor can press it again.
 */
export const settleCreativeShow = (showId: string, isShown: boolean): void => {
  const view = pendingCreativeShows.get(showId);
  if (!view) return;
  pendingCreativeShows.delete(showId);
  if (isShown) handleDestinationOpened(view);
};
