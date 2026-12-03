import { Config } from "@/lib/common/config";
import { Logger } from "@/lib/common/logger";
import { setIsSurveyRunning } from "@/lib/survey/widget";
import { type Result, okVoid } from "@/types/error";
import { reconcileCreatives } from "@/web/creatives";
import { cancelScheduledSurvey, checkTimeOnPage, getNoCodeActions, trackNoCode } from "@/web/no-code";
import { matchesUrlFilters } from "@/web/url-filters";

/**
 * The old JS Core's `checkPageUrl` (`lib/survey/no-code-action.ts`). The web shell sends the page URL
 * after setup, on `registerRouteChange()` and on every SPA navigation. Creatives are decided first, so
 * they are on the page before any page-view action is tracked. Then each page-view action whose URL
 * filters match is tracked; a page that no longer matches calls off that action's survey if it is still
 * waiting out its delay. The time-on-page timers are checked last.
 *
 * It runs as one queued command, so it tracks directly rather than queueing each action: the queue answers
 * a command once it has run, so queueing from inside a queued command would wait on itself.
 */
export const checkPageUrl = async (url: string): Promise<Result<void, unknown>> => {
  Logger.getInstance().debug(`Checking page url: ${url}`);

  reconcileCreatives();

  // No config (a reset while the page stays open): there is nothing to match.
  if (!Config.getInstance().peek()) return okVoid();

  for (const action of getNoCodeActions("pageView")) {
    const urlFilters = action.noCodeConfig?.urlFilters ?? [];
    const connector = action.noCodeConfig?.urlFiltersConnector ?? "or";

    if (matchesUrlFilters(url, urlFilters, connector)) {
      await trackNoCode(action.name, "page view");
    } else if (cancelScheduledSurvey(action.name)) {
      setIsSurveyRunning(false);
    }
  }

  checkTimeOnPage(url);

  return okVoid();
};
