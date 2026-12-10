import {
  type TCreativeView,
  createShareRolls,
  getCountedPage,
  resolve,
  resolveClick,
} from "@formbricks/creatives";
import { getStartInfo } from "@/bridge/host";
import { type TTimerId, cancelTimer, startTimer } from "@/bridge/timers";
import { Config } from "@/lib/common/config";
import { Logger } from "@/lib/common/logger";
import { getIsSetup } from "@/lib/common/status";
import { TimeoutStack } from "@/lib/common/timeout-stack";
import { closeSurvey, getOpenSurveyIds, renderWidget, setIsSurveyRunning } from "@/lib/survey/widget";
import { getActiveState } from "@/lib/workspace/active-state";
import type { TTargetingSurvey } from "@/types/config";
import { countClick, countImpressions, stopCountingCreatives } from "@/web/creative-events";
import { sendWebMessage } from "@/web/host";
import { WEB_STORAGE_KEYS } from "@/web/messages";
import { getPageFacts, readStored, writeStored } from "@/web/page";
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

const { area: DISMISSED_AREA, key: DISMISSED_KEY } = WEB_STORAGE_KEYS.dismissedCreatives;
const { area: SHARE_AREA, key: SHARE_KEY } = WEB_STORAGE_KEYS.creativeShare;

/** What the shell was last told to show, so an unchanged page sends nothing and a press finds its view. */
let shownViews: TCreativeView[] = [];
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
/** Presses waiting for their survey's `survey.show`, by survey id. */
const pendingCreativeClicks = new Map<string, TCreativeView>();
/** `survey.show` id → the creative whose press it is, until the shell says whether the survey showed. */
const pendingCreativeShows = new Map<string, TCreativeView>();

const syncPageView = (): void => {
  const page = getCountedPage(getPageFacts().url);
  if (page === pageView.page) return;
  pageView.page = page;
  pageView.firedActions.clear();
};

/**
 * The banners the visitor closed stay closed for the rest of the visit: sessionStorage, like the visit
 * store, so they survive the next page of a multi-page site (a fresh `setup()`) and a reload, and a new
 * tab starts over. With storage blocked a dismiss lasts as long as this document.
 */
let dismissed: Set<string> | null = null;

const getDismissed = (): Set<string> => {
  if (dismissed) return dismissed;
  dismissed = new Set();
  try {
    const stored: unknown = JSON.parse(readStored(DISMISSED_KEY) ?? "[]");
    if (Array.isArray(stored)) for (const id of stored) if (typeof id === "string") dismissed.add(id);
  } catch {
    // Unreadable storage: nothing was dismissed yet.
  }
  return dismissed;
};

const dismissBanner = (id: string): void => {
  const ids = getDismissed();
  ids.add(id);
  writeStored(DISMISSED_AREA, DISMISSED_KEY, JSON.stringify([...ids]));
  reconcileCreatives();
};

/** The share rolls' storage, through the shell: `localStorage` under `formbricks-creative-share`. */
const shareStorage = {
  getItem: (): string | null => readStored(SHARE_KEY) ?? null,
  setItem: (_key: string, value: string): void => {
    writeStored(SHARE_AREA, SHARE_KEY, value);
  },
};

const showCreatives = (views: TCreativeView[]): void => {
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

    const { creatives, nextChangeAt } = resolve({
      creatives: workspace.data.creatives ?? [],
      surveys: workspace.data.surveys,
      page: {
        now,
        firedActions: pageView.firedActions,
        showConditionsContext: getShowConditionsContext(),
        // What a survey's language is chosen from, so a creative follows its survey.
        language: {
          explicit: user.data.language,
          browser: [...(getStartInfo()?.preferredLanguages ?? [])],
        },
      },
      getShareRoll,
    });

    showCreatives(creatives.filter(({ id }) => !getDismissed().has(id)));
    // With none shown too: a page view with no creatives still ends the last one, so coming back to
    // that page counts its creatives again.
    countImpressions(shownViews.map(({ id }) => id));
    scheduleNextChange(nextChangeAt, now);
  } catch (error) {
    Logger.getInstance().error(`Could not show creatives: ${String(error)}`);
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
  reconcileCreatives();
};

/** Takes every creative off the page and stops their schedule timer and counting. */
export const removeCreatives = (): void => {
  showCreatives([]);
  dismissed = null;
  pageView.firedActions.clear();
  scheduleNextChange(null, 0);
  stopCountingCreatives();
};

/** A press that opened the creative's Destination. */
const handleDestinationOpened = (view: TCreativeView): void => {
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
  creativeId: string,
  close: readonly string[]
): Promise<void> => {
  const timeoutStack = TimeoutStack.getInstance();
  // `remove` replaces the stack's array rather than changing it, so walking this one is safe.
  for (const { timeoutId, fired } of timeoutStack.getTimeouts()) {
    if (!fired) timeoutStack.remove(timeoutId);
  }
  if (close.length > 0) closeSurvey();
  setIsSurveyRunning(false);

  creativeOpeners.set(survey.id, creativeId);
  // A press whose survey never shows leaves nothing behind, or a later ordinary show of that survey would
  // pass as this press: no show conditions, and a click counted for this creative.
  const forgetThisPress = (): void => {
    // A later press for the same survey replaced both entries: they are that press's now.
    if (creativeOpeners.get(survey.id) !== creativeId) return;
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

/** `creative.click`: what pressing the creative does. Never the survey trigger. */
export const handleCreativeClick = (id: string): void => {
  const view = shownViews.find((shown) => shown.id === id);
  if (!view) return;
  const click = resolveClick(view, getOpenSurveyIds());
  if (click.kind === "none") return;

  if (click.kind === "openTab") {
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
  pendingCreativeClicks.set(survey.id, view);
  void openSurveyForCreative(survey, view.id, click.close);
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
