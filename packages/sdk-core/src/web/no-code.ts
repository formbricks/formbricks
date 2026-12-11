import { type TTimerId, cancelTimer, startTimer } from "@/bridge/timers";
import { CommandQueue, CommandType } from "@/lib/common/command-queue";
import { Config } from "@/lib/common/config";
import { Logger } from "@/lib/common/logger";
import { TimeoutStack } from "@/lib/common/timeout-stack";
import { trackNoCodeAction } from "@/lib/survey/action";
import { setIsSurveyRunning } from "@/lib/survey/widget";
import { getActiveState } from "@/lib/workspace/active-state";
import type { TWorkspaceState, TWorkspaceStateActionClass } from "@/types/config";
import { type Result, okVoid } from "@/types/error";
import { sendWebMessage } from "@/web/host";
import type { TClickAction, TWebCommandArgs } from "@/web/messages";
import { getPageFacts } from "@/web/page";
import { matchesUrlFilters } from "@/web/url-filters";

/**
 * The rules of no-code actions (click, exit intent, 50 % scroll, time on page), moved from the old JS
 * Core's `lib/survey/no-code-action.ts`. The web shell listens to the page and says what happened; SDK
 * Core checks each action's URL filters and tracks it. For a click the shell also answers "does this
 * element match?", since only it has the DOM: it gets the click actions' selectors from here.
 */

type TNoCodeType = NonNullable<TWorkspaceStateActionClass["noCodeConfig"]>["type"];

/**
 * The workspace's no-code actions of one type, or none while there is no config. The listeners outlive
 * it: a reset clears the config while the page stays open, and then there is nothing to match (ENG-6775).
 */
export const getNoCodeActions = (type: TNoCodeType): TWorkspaceStateActionClass[] => {
  const config = Config.getInstance().peek();
  if (!config) {
    Logger.getInstance().debug("Skipping the no-code action check: no configuration.");
    return [];
  }
  return getActiveState(config).data.actionClasses.filter(
    (action) => action.type === "noCode" && action.noCodeConfig?.type === type
  );
};

const passesUrlFilters = (action: TWorkspaceStateActionClass, url: string): boolean =>
  matchesUrlFilters(
    url,
    action.noCodeConfig?.urlFilters ?? [],
    action.noCodeConfig?.urlFiltersConnector ?? "or"
  );

const NO_CODE_CONTEXT: Record<TWebCommandArgs["noCodeAction"]["kind"], string> = {
  click: "click",
  exitIntent: "exit intent",
  fiftyPercentScroll: "scroll",
};

/** Tracks one no-code action and logs a failure; the actions after it still run. */
export const trackNoCode = async (actionName: string, context: string): Promise<void> => {
  const result = await trackNoCodeAction(actionName);
  if (!result.ok) {
    Logger.getInstance().error(`Error in no-code ${context} action '${actionName}': ${result.error.message}`);
  }
};

/**
 * `noCodeAction`: the shell saw a click (with the click actions whose selectors matched), an exit intent
 * (the pointer left through the top of the page) or a 50 % scroll. Each matching action whose URL filters
 * pass the page is tracked, in order. One queued command, so it tracks directly: queueing from inside a
 * queued command would wait on itself.
 */
export const runNoCodeAction = async (
  event: TWebCommandArgs["noCodeAction"]
): Promise<Result<void, unknown>> => {
  const { url } = getPageFacts();
  const candidates =
    event.kind === "click"
      ? getNoCodeActions("click").filter((action) => event.actionNames.includes(action.name))
      : getNoCodeActions(event.kind);

  for (const action of candidates) {
    if (passesUrlFilters(action, url)) await trackNoCode(action.name, NO_CODE_CONTEXT[event.kind]);
  }
  return okVoid();
};

/** The click actions' selectors the shell matches clicks against, sent whenever the state changes. */
export const sendClickActions = (state: TWorkspaceState): void => {
  const actions: TClickAction[] = [];
  for (const action of state.data.actionClasses) {
    const config = action.noCodeConfig;
    if (action.type !== "noCode" || config?.type !== "click") continue;
    const { cssSelector, innerHtml } = config.elementSelector;
    // Neither set matches nothing (the old `evaluateNoCodeConfigClick`).
    if (!cssSelector && !innerHtml) continue;
    actions.push({ name: action.name, cssSelector, innerHtml });
  }
  sendWebMessage({ type: "noCode.clickActions", actions });
};

/**
 * Drops an action's scheduled survey and says whether there was really one to cancel. A survey still
 * waiting out its delay is called off, so the one-survey guard can be released. One already on screen is
 * spent either way, but `false` keeps the guard held, or the next trigger stacks a second survey on top of
 * it (ENG-2849).
 */
export const cancelScheduledSurvey = (actionName: string): boolean => {
  const timeoutStack = TimeoutStack.getInstance();
  const scheduled = timeoutStack.getTimeouts().find((timeout) => timeout.event === actionName);
  if (!scheduled) return false;
  timeoutStack.remove(scheduled.timeoutId);
  return !scheduled.fired;
};

// Time on page (`pageDwell`): one timer per action, for the page (URL) it started on.
type TTimeOnPageState =
  | { status: "running"; pageKey: string; timerId: TTimerId }
  | { status: "fired"; pageKey: string };
const timeOnPageTimers = new Map<string, TTimeOnPageState>();

/**
 * Starts a time-on-page timer for each `pageDwell` action whose URL filters match this page, restarts
 * one whose page changed, and stops (and calls off the survey of) each that no longer matches. Runs on
 * every page view, after the page-view actions.
 */
export const checkTimeOnPage = (url: string): void => {
  const logger = Logger.getInstance();
  const matching = new Set<string>();

  for (const action of getNoCodeActions("pageDwell")) {
    const config = action.noCodeConfig;
    if (config?.type !== "pageDwell" || !passesUrlFilters(action, url)) continue;

    matching.add(action.name);
    const existing = timeOnPageTimers.get(action.name);
    if (existing?.pageKey === url) continue;

    if (existing?.status === "running") {
      logger.debug(`Time on page timer for "${action.name}" restarting — page changed to ${url}`);
      cancelTimer(existing.timerId);
    }

    const { timeInSeconds } = config;
    const actionName = action.name;
    logger.debug(`Starting time on page timer for "${actionName}" (${timeInSeconds.toString()}s)`);
    const timerId = startTimer(() => {
      logger.debug(
        `Time on page timer for "${actionName}" completed after ${timeInSeconds.toString()}s — firing action`
      );
      timeOnPageTimers.set(actionName, { status: "fired", pageKey: url });
      void CommandQueue.getInstance().add(
        () => trackNoCode(actionName, "time on page"),
        CommandType.GeneralAction,
        true
      );
    }, timeInSeconds * 1000);
    timeOnPageTimers.set(actionName, { status: "running", pageKey: url, timerId });
  }

  for (const [actionName, entry] of timeOnPageTimers) {
    if (matching.has(actionName)) continue;
    if (entry.status === "running") {
      logger.debug(
        `Time on page timer for "${actionName}" interrupted — user navigated away before completion`
      );
      cancelTimer(entry.timerId);
    }
    timeOnPageTimers.delete(actionName);
    if (cancelScheduledSurvey(actionName)) setIsSurveyRunning(false);
  }
};
