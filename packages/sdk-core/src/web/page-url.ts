import { Config } from "@/lib/common/config";
import { Logger } from "@/lib/common/logger";
import { TimeoutStack } from "@/lib/common/timeout-stack";
import { trackNoCodeAction } from "@/lib/survey/action";
import { setIsSurveyRunning } from "@/lib/survey/widget";
import { type Result, okVoid } from "@/types/error";
import { matchesUrlFilters } from "@/web/url-filters";

/**
 * Drops an action's scheduled survey and says whether there was really one to cancel. A survey still
 * waiting out its delay is called off, so the one-survey guard can be released. One already on screen is
 * spent either way, but `false` keeps the guard held, or the next trigger stacks a second survey on top of
 * it (ENG-2849).
 */
const cancelScheduledSurvey = (actionName: string): boolean => {
  const timeoutStack = TimeoutStack.getInstance();
  const scheduled = timeoutStack.getTimeouts().find((timeout) => timeout.event === actionName);
  if (!scheduled) return false;
  timeoutStack.remove(scheduled.timeoutId);
  return !scheduled.fired;
};

/**
 * The page-view part of the old JS Core's `checkPageUrl` (`lib/survey/no-code-action.ts`). The web shell
 * sends the page URL after setup, on `registerRouteChange()` and on every SPA navigation. Each page-view
 * action whose URL filters match is tracked; a page that no longer matches calls off that action's survey
 * if it is still waiting out its delay.
 *
 * It runs as one queued command, so it tracks directly rather than queueing each action: the queue answers
 * a command once it has run, so queueing from inside a queued command would wait on itself.
 *
 * Not here yet (ENG-7734): creatives are decided first on every page view, and the time-on-page timers
 * (`pageDwell`) are checked last.
 */
export const checkPageUrl = async (url: string): Promise<Result<void, unknown>> => {
  const logger = Logger.getInstance();
  logger.debug(`Checking page url: ${url}`);

  // No config (a reset while the page stays open): there is nothing to match.
  const config = Config.getInstance().peek();
  if (!config) return okVoid();

  const pageViewActions = config.workspace.data.actionClasses.filter(
    (action) => action.type === "noCode" && action.noCodeConfig?.type === "pageView"
  );

  for (const action of pageViewActions) {
    const urlFilters = action.noCodeConfig?.urlFilters ?? [];
    const connector = action.noCodeConfig?.urlFiltersConnector ?? "or";

    if (matchesUrlFilters(url, urlFilters, connector)) {
      const result = await trackNoCodeAction(action.name);
      if (!result.ok) {
        logger.error(`Error in no-code page view action '${action.name}': ${result.error.message}`);
      }
    } else if (cancelScheduledSurvey(action.name)) {
      setIsSurveyRunning(false);
    }
  }

  return okVoid();
};
